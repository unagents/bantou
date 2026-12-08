/**
 * スリープ中の session の身代わり peer を、center とは別の process で出す。
 *
 * messenger の broker は、同じ pid・host の peer を 1 つだけ保つ（register で同じ pid の古い peer を消す）。
 * 身代わりを center の中に置くと、center 自身の peer と互いに追い出し合い、同名の peer が並ぶ。そのため 1 session = 1 子 process にする。
 * 子は `bantou-center stand-in --name <peer 名>`。peer を登録し、届いた message を 1 行の JSON で stdout に出す。
 * 親（center）の終了（stdin が閉じる）・SIGTERM で peer を外して終わる。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { hostname } from "node:os";
import { createBrokerClient, createMessengerClient, loadConfig, resolveBroker } from "@unagents/messenger-client";
import { brokerOptions, type LinkClient, type LinkInbound, type LinkPeer } from "./server-link.js";
import type { Logger } from "./log.js";
import { selfCommand } from "./status-line.js";

export const STAND_IN_USAGE = "usage: bantou-center stand-in --name <peer name> [--broker-url <url>]";
const READY = "ready";

/** 身代わりの子 process を止める上限。SIGTERM の後これだけ待って閉じなければ SIGKILL する。 */
export const STAND_IN_STOP_TIMEOUT_MS = 10_000;

/**
 * 同名の peer を「生きていない」と見なす、最後に見えた時刻（last_seen）からの経過のしきい値。
 * messenger の client は 15 秒ごとに heartbeat を送る。生きている peer の last_seen は通常 15 秒より新しい。
 * heartbeat を 2 回続けて欠いた（30 秒）上に、遅延・broker と center の時計のずれの余裕 10 秒を足した 40 秒より古い物だけを古い登録とする
 * （broker 自身は約 60 秒で失効させる。それより前に外すため 60 秒未満にする）。
 * agent-messenger 0.14.0 の broker は同じ名前の登録を待たせ・断るので、生きている本人（起きた claude）を外すと本人の messenger が登録できなくなる。
 */
export const STALE_PEER_MS = 40_000;

/** broker への POST の最小形（テストで偽物に差し替える）。 */
export type BrokerPost = (path: "/list-peers" | "/unregister", body: Record<string, unknown>) => Promise<unknown>;

/**
 * 眠らせた claude の古い登録を broker から外す。
 * claude が SIGKILL・強制終了などで止まると、その messenger client が登録を外せず、broker に約 60 秒残る。同名が並ぶと名前宛ての送信は
 * `Name "<name>" is ambiguous` で失敗し、身代わりに届かない。
 * 外すのは、同じ host の同名の自分以外の peer のうち、last_seen が STALE_PEER_MS より古い物だけ（生きている本人の登録は外さない）。
 * last_seen が無い・読めない peer は、生死を判断できないので外さない。
 * 外した peer の id の一覧を返す。失敗は投げない（外せなければ従来どおり、約 60 秒後の失効に任せる）。
 */
export async function evictStaleSameName(
  post: BrokerPost,
  name: string,
  ownId: string | null,
  host: string,
  log: (m: string) => void,
  opts: { now?: () => number; staleMs?: number } = {},
): Promise<string[]> {
  const evicted: string[] = [];
  const now = (opts.now ?? Date.now)();
  const staleMs = opts.staleMs ?? STALE_PEER_MS;
  try {
    type P = { id: string; name?: string; hostname?: string; last_seen?: string };
    // broker 0.10.0 の /list-peers は peer の配列をそのまま返す
    const r = (await post("/list-peers", { scope: "all", ...(ownId ? { exclude_id: ownId } : {}) })) as P[] | { peers?: P[] };
    for (const p of Array.isArray(r) ? r : (r.peers ?? [])) {
      if (p.name !== name || p.id === ownId || (p.hostname !== undefined && p.hostname !== host)) continue;
      const seen = p.last_seen ? Date.parse(p.last_seen) : NaN;
      if (!Number.isFinite(seen) || now - seen < staleMs) {
        log(`同名の登録は最近見えている（生きている）ので外さない: peer=${p.id} last_seen=${p.last_seen ?? "-"}`);
        continue;
      }
      try {
        await post("/unregister", { id: p.id });
        evicted.push(p.id);
      } catch (e) {
        log(`古い同名の登録を外せない: peer=${p.id} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    log(`同名の登録を調べられない: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (evicted.length > 0) log(`眠らせた claude の古い同名の登録を外した: name=${name} peer=${evicted.join(",")}`);
  return evicted;
}

/** 身代わりの終わり方の部品（テストで偽物に差し替える）。 */
export interface StandInShutdown {
  /** 登録を外す前に mailbox に残った message を受け取る（受けた分は emit に渡る）。受けた message の配列を返す。 */
  drain: () => Promise<unknown[]>;
  /** 登録を外す。 */
  close: () => Promise<unknown>;
  /** 外した後に broker に残っている、受け取り済みで未確認の message。 */
  leftover: () => Promise<{ id: number }[]>;
  /** 親へ渡す。同じ id は 1 度だけにするのは emit 側。 */
  emit: (m: { id: number }) => void;
}

/**
 * 身代わりを終える。登録を外すと broker は未受信の message を捨てるため、外す前に受け取り切り、外した後も残りを拾う（message を捨てない）。
 * どの段の失敗も後の段を止めない。
 */
export async function shutdownStandIn(s: StandInShutdown): Promise<void> {
  // 受信が落ち着くまで（空振りが 2 回続くまで）繰り返す。受信中の dispatch と重なっても取りこぼさない
  for (let quiet = 0, n = 0; quiet < 2 && n < 20; n++) {
    const got = await s.drain().catch(() => [] as unknown[]);
    quiet = got.length > 0 ? 0 : quiet + 1;
  }
  await s.close().catch(() => {});
  for (const m of await s.leftover().catch(() => [])) s.emit(m);
}

/** messenger に出す説明。身代わりは眠っている間だけでなく、受け口の無いエージェント（codex）の起きている間も受けるので、「スリープ中」とは書かない。 */
export const standInSummary = (host: string): string => `center ${host} (session の messenger の受け口。center の身代わり)`;

/** 身代わりの子 process の引数（`stand-in --name <名前>`。brokerUrl が在る時だけ `--broker-url <url>` を足す。鍵は渡さない）。 */
export function standInArgs(peerName: string, brokerUrl?: string): string[] {
  return ["stand-in", "--name", peerName, ...(brokerUrl ? ["--broker-url", brokerUrl] : [])];
}

/** 子 process 側。登録できたら {"ready":true}、message が届くたびに {"message":{...}} を 1 行ずつ出す。 */
export async function runStandIn(argv: string[], io: { out: (l: string) => void; err: (l: string) => void }): Promise<number | "serving"> {
  const i = argv.indexOf("--name");
  const name = i >= 0 ? argv[i + 1] : undefined;
  if (!name) {
    io.err(STAND_IN_USAGE);
    return 2;
  }
  // center の config の brokerUrl（在れば center と同じ option: env の host を外し・discovery を切り、その URL だけを broker にする）
  const bi = argv.indexOf("--broker-url");
  const bopts = brokerOptions(bi >= 0 ? argv[bi + 1] : undefined);
  const client = createMessengerClient({
    name,
    summary: standInSummary(hostname()),
    autoStartBroker: false,
    log: (m) => io.err(m),
    ...bopts,
  });
  const emitted = new Set<number>();
  const emit = (m: unknown): void => {
    const msg = m as unknown as LinkInbound & { id: number };
    if (emitted.has(msg.id)) return;
    emitted.add(msg.id);
    io.out(JSON.stringify({ message: { from_id: msg.from_id, from_name: msg.from_name, text: msg.text, mode: msg.mode, meta: msg.meta ?? null } }));
  };
  client.onMessage(emit);
  let broker: ReturnType<typeof createBrokerClient> | null = null;
  try {
    await client.connect();
  } catch (e) {
    io.err(`messenger に接続できない: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // 古い同名の登録を外してから ready を出す（親は ready の後に名前宛ての message を受け付ける）
  try {
    const cfg = bopts.config ?? loadConfig(process.env);
    broker = createBrokerClient(cfg.token);
    await resolveBroker(cfg, broker, (m) => io.err(m), bopts.brokers);
    const b = broker;
    await evictStaleSameName((path, body) => b.post(path as "/unregister", body as { id: string }), name, client.peer.id, hostname(), (m) => io.err(m));
  } catch (e) {
    io.err(`古い同名の登録の掃除に失敗: ${e instanceof Error ? e.message : String(e)}`);
  }
  io.out(JSON.stringify({ [READY]: true }));
  let finishing = false;
  const done = (): void => {
    if (finishing) return;
    finishing = true;
    const id = client.peer.id;
    void shutdownStandIn({
      // checkMessages は poll → handler（= emit）→ 確認まで行い、まだ確認されていない message を返す
      drain: async () => {
        const left = await client.checkMessages();
        for (const m of left) emit(m);
        return left;
      },
      close: () => client.close(),
      leftover: async () => (broker && id ? ((await broker.post("/get-buffered-messages", { id })) as { messages: { id: number }[] }).messages : []),
      emit,
    }).finally(() => process.exit(0));
  };
  // 親からの命令（1 行の JSON）。送り手の名前は、この身代わりの登録名（= <session>-cap）で、命令では決められない
  createInterface({ input: process.stdin }).on("line", (line) => {
    let c: { id?: number; send?: { to: string; text: string }; peers?: boolean };
    try {
      c = JSON.parse(line) as typeof c;
    } catch {
      return;
    }
    const reply = (r: Record<string, unknown>): void => io.out(JSON.stringify({ reply: { id: c.id, ...r } }));
    if (c.send) client.send(c.send.to, c.send.text, "pull").then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    else if (c.peers) {
      const lp = (client as unknown as { listPeers?: LinkClient["listPeers"] }).listPeers;
      if (!lp) reply({ ok: false, error: "列挙に対応していない" });
      else lp.call(client, "all").then((peers) => reply({ ok: true, peers }), (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    }
  });
  process.stdin.on("end", done);
  process.stdin.on("close", done);
  process.stdin.resume();
  process.once("SIGTERM", done);
  process.once("SIGINT", done);
  return "serving";
}

/** 親（center）側。LinkClient の形で身代わりの子 process を扱う（connect = 子を起動して登録を待つ、close = 子を止める）。 */
export function createProcessStandInClient(
  peerName: string,
  log: Logger,
  opts: { command?: string[]; env?: NodeJS.ProcessEnv; readyTimeoutMs?: number; brokerUrl?: string } = {},
): LinkClient {
  let child: ChildProcess | null = null;
  const handlers = new Set<(m: LinkInbound) => void | Promise<void>>();
  const waiting = new Map<number, { resolve: (r: { peers?: LinkPeer[] }) => void; reject: (e: Error) => void }>();
  let seq = 0;
  /** 子へ命令を送り、返事を待つ（送り手は子の登録名になる）。 */
  const ask = (cmd: Record<string, unknown>): Promise<{ peers?: LinkPeer[] }> =>
    new Promise((resolve, reject) => {
      const stdin = child?.stdin;
      if (!stdin) return reject(new Error("身代わりが動いていない"));
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      stdin.write(`${JSON.stringify({ id, ...cmd })}\n`, (e) => {
        if (e) {
          waiting.delete(id);
          reject(e);
        }
      });
      setTimeout(() => {
        if (waiting.delete(id)) reject(new Error("身代わりの返事がない"));
      }, 15_000).unref();
    });
  /** 子を止める。子は止まる前に mailbox の message を出し切る。子の stdio が閉じてから返す（上限あり）。 */
  const stop = (): Promise<void> => {
    const c = child;
    child = null;
    if (!c) return Promise.resolve();
    const closed = new Promise<void>((r) => {
      if (c.exitCode !== null || c.signalCode !== null) return r();
      c.once("close", () => r());
      const t = setTimeout(() => {
        c.kill("SIGKILL");
        r();
      }, STAND_IN_STOP_TIMEOUT_MS);
      t.unref();
    });
    c.stdin?.end();
    c.kill("SIGTERM");
    return closed;
  };
  return {
    connect: () =>
      new Promise<void>((resolve, reject) => {
        const [cmd, ...rest] = opts.command ?? [...selfCommand(), ...standInArgs(peerName, opts.brokerUrl)];
        const c = spawn(cmd, rest, { env: opts.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
        child = c;
        let settled = false;
        const settle = (err?: Error): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) {
            if (child === c) void stop();
            reject(err);
          } else resolve();
        };
        const timer = setTimeout(() => settle(new Error("身代わりの peer の登録がタイムアウト")), opts.readyTimeoutMs ?? 30_000);
        timer.unref();
        c.stdin?.on("error", () => {});
        c.stderr?.on("data", (d: Buffer) => {
          for (const l of d.toString("utf8").split("\n")) if (l.trim()) log(`messenger(${peerName} 身代わり): ${l.trim()}`);
        });
        createInterface({ input: c.stdout! }).on("line", (line) => {
          let v: { ready?: boolean; message?: LinkInbound; reply?: { id: number; ok: boolean; error?: string; peers?: LinkPeer[] } };
          try {
            v = JSON.parse(line) as typeof v;
          } catch {
            return;
          }
          if (v.reply) {
            const w = waiting.get(v.reply.id);
            waiting.delete(v.reply.id);
            if (w) v.reply.ok ? w.resolve(v.reply) : w.reject(new Error(v.reply.error ?? "失敗"));
          } else if (v.ready) settle();
          else if (v.message) for (const h of handlers) void Promise.resolve(h(v.message)).catch((e) => log(`身代わり peer の受信処理が失敗: ${e instanceof Error ? e.message : String(e)}`));
        });
        c.once("error", (e) => settle(new Error(`身代わりの子 process を起動できない: ${e.message}`)));
        c.once("exit", (code, signal) => {
          if (child === c) child = null;
          settle(new Error(`身代わりの子 process が終了（code=${code ?? "-"} signal=${signal ?? "-"}）`));
        });
      }),
    close: async () => {
      await stop();
      // 子が最後に出した行を readline が渡し終えるのを待つ
      await new Promise<void>((r) => setImmediate(r));
    },
    send: async (to, text) => {
      await ask({ send: { to, text } });
    },
    listPeers: async () => (await ask({ peers: true })).peers ?? [],
    onMessage: (h) => {
      handlers.add(h);
      return () => handlers.delete(h);
    },
  };
}
