/**
 * 身代わりの子の後片付け（本物の子 process と、確認・登録の取り消しを真似る偽の broker）。
 * a. 親を SIGKILL し、後片付けの途中（確認の返事を遅らせる）に親の見張りが動く
 * b. 止める時、控えへ書いた直後・確認の直前に子を SIGKILL
 * c. 後片付けの上限を超えて broker が応えない
 * どれも、子が終わった後に次の center が引き取り（adoptOrphanChild）、message は控えに 1 件だけ残る。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import * as si from "../src/stand-in.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "cleanup-"));
const procs: number[] = [];
after(() => {
  for (const pid of procs)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* 終わっている */
    }
  rmSync(tmpRoot, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !f() && Date.now() < end; ) await sleep(25);
  return f();
};

type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1; acked: boolean };
/** 偽の broker。ackDelayMs: 確認は先に効かせ、返事だけ遅らせる。onAck: 確認が届いた時（true を返すと確認を効かせず、返事もしない）。hang: 全部に返事をしない。 */
function fakeBroker() {
  const peers = new Map<string, { id: string; name: string }>();
  const messages: Msg[] = [];
  const pending: ServerResponse[] = [];
  let np = 1;
  let nm = 1;
  const o: { ackDelayMs: number; onAck?: (ids: number[]) => boolean; hang: boolean } = { ackDelayMs: 0, hang: false };
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/register": (b) => {
      const id = `p${np++}`;
      peers.set(id, { id, name: String(b.name ?? "") });
      return { id };
    },
    "/heartbeat": (b) => (peers.has(String(b.id)) ? { ok: true } : { ok: false, error: "unknown peer" }),
    "/list-peers": () => [...peers.values()],
    "/poll-messages": (b) => {
      const out = messages.filter((m) => m.to_id === b.id && m.delivered === 0 && !m.acked);
      for (const m of out) m.delivered = 1;
      return { messages: out };
    },
    "/acknowledge-messages": (b) => {
      const ids = new Set(b.message_ids as number[]);
      for (const m of messages) if (m.to_id === b.id && ids.has(m.id)) m.acked = true;
      return { ok: true };
    },
    "/get-buffered-messages": (b) => ({ messages: messages.filter((m) => m.to_id === b.id && m.delivered === 1 && !m.acked) }),
    "/unregister": (b) => {
      peers.delete(String(b.id));
      for (const m of messages) if (m.to_id === b.id) m.acked = true;
      return { ok: true };
    },
  };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") return void res.end(JSON.stringify({ status: "ok", id: "fake" }));
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (o.hang) return void pending.push(res);
      const b = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      if (req.url === "/acknowledge-messages" && o.onAck?.(b.message_ids as number[])) return void pending.push(res);
      const h = routes[req.url ?? ""];
      const out = JSON.stringify(h ? h(b) : { ok: false });
      if (req.url === "/acknowledge-messages" && o.ackDelayMs) return void setTimeout(() => res.end(out), o.ackDelayMs);
      res.end(out);
    });
  });
  return new Promise<{
    port: number;
    o: typeof o;
    close: () => Promise<void>;
    has: (id: string) => boolean;
    last: () => string;
    /** 受け取り済み・未確認の message を積む（子が受けたが確認していない形）。 */
    buffered: (to: string, text: string) => Msg;
  }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        o,
        close: () => {
          for (const r of pending) r.destroy();
          server.closeAllConnections();
          return new Promise((r) => server.close(() => r()));
        },
        has: (id) => peers.has(id),
        last: () => `p${np - 1}`,
        buffered: (to, text) => {
          const m: Msg = { id: nm++, from_id: "s", from_name: "sender", to_id: to, text, mode: "pull", delivered: 1, acked: false };
          messages.push(m);
          return m;
        },
      }),
    ),
  );
}

const cli = join(import.meta.dirname, "../src/cli.ts");
const envOf = (port: number): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: process.env.HOME, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_DISCOVERY: "off" });
const childArgs = (spool: string) => ["--import", "tsx", cli, "stand-in", "--name", "alpha-cap", "--spool-dir", spool];
/** 控えの中の、本文 text の件数。 */
const spooled = (spool: string, text: string): number =>
  !existsSync(spool) ? 0 : readdirSync(spool).filter((f) => f.endsWith(".json") && (JSON.parse(readFileSync(join(spool, f), "utf8")) as { message: { text: string } }).message.text === text).length;
/** 親（center）が ready で書く登録の記録（この test では親が center でないので、test が書く）。 */
const record = (spool: string, id: string, pid: number, port: number) => {
  mkdirSync(spool, { recursive: true });
  const ps = typeof si.procStart === "function" ? si.procStart(pid) : undefined;
  writeFileSync(join(spool, "child.reg"), JSON.stringify({ id, pid, brokerUrl: `http://127.0.0.1:${port}`, startedAt: Date.now(), ...(ps ? { procStart: ps } : {}) }), { mode: 0o600 });
};
/** 次の center の引き取り（d05ffd1 には無い）。 */
const adopt = async (spool: string, port: number) =>
  typeof si.adoptOrphanChild === "function" ? si.adoptOrphanChild(spool, { env: envOf(port), brokerUrl: `http://127.0.0.1:${port}`, log: () => {}, waitMs: 500 }) : "absent";

/** 子を直に起動し、ready を待つ。 */
async function directChild(port: number, spool: string): Promise<ChildProcess> {
  const c = spawn(process.execPath, childArgs(spool), { env: envOf(port), stdio: ["pipe", "pipe", "ignore"] });
  procs.push(c.pid!);
  await new Promise<void>((r) => createInterface({ input: c.stdout! }).on("line", (l) => l.includes('"ready"') && r()));
  return c;
}
/** 親（中継の process）の下で子を起動し、ready を待つ。親の pid と子の pid を返す。 */
async function childUnderParent(port: number, spool: string): Promise<{ parent: ChildProcess; pid: number }> {
  const script = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,JSON.parse(process.argv[1]),{stdio:['pipe','pipe','ignore']});require('node:readline').createInterface({input:c.stdout}).on('line',(l)=>{if(l.includes('"ready"'))process.stdout.write(JSON.stringify({pid:c.pid})+'\\n')});setInterval(()=>{},1000)`;
  const parent = spawn(process.execPath, ["-e", script, JSON.stringify(childArgs(spool))], { env: envOf(port), stdio: ["ignore", "pipe", "ignore"] });
  procs.push(parent.pid!);
  const pid = await new Promise<number>((r) => createInterface({ input: parent.stdout! }).on("line", (l) => r((JSON.parse(l) as { pid: number }).pid)));
  procs.push(pid);
  return { parent, pid };
}

test("後片付け a: 親を SIGKILL。確認の返事が遅れる間に親の見張りが動いても、message は控えに 1 件だけ残り、登録は外れる", { timeout: 40_000 }, async (t) => {
  const b = await fakeBroker();
  try {
    const spool = join(mkdtempSync(join(tmpRoot, "a-")), "spool");
    const { parent, pid } = await childUnderParent(b.port, spool);
    const id = b.last();
    record(spool, id, pid, b.port);
    const m = b.buffered(id, "m-a");
    b.o.ackDelayMs = 3_000;
    parent.kill("SIGKILL");
    assert.ok(await until(() => !alive(pid), 15_000), "子が終わらない");
    const shape = { spooled: spooled(spool, "m-a"), acked: m.acked, registered: b.has(id) };
    t.diagnostic(`子が終わった時: ${JSON.stringify(shape)}`);
    const r = await adopt(spool, b.port);
    t.diagnostic(`引き取り: ${r}`);
    assert.equal(spooled(spool, "m-a"), 1, `message が控えに 1 件だけ残らない（子が終わった時 ${JSON.stringify(shape)}）`);
    assert.equal(b.has(id), false, "登録が残った");
  } finally {
    await b.close();
  }
});

test("後片付け b: 止める時、控えへ書いた直後・確認の直前に子を SIGKILL。次の center の引き取りと合わせて 1 件", { timeout: 40_000 }, async (t) => {
  const b = await fakeBroker();
  try {
    const spool = join(mkdtempSync(join(tmpRoot, "b-")), "spool");
    const c = await directChild(b.port, spool);
    const id = b.last();
    record(spool, id, c.pid!, b.port);
    const m = b.buffered(id, "m-b");
    let atAck = -1;
    b.o.onAck = (ids) => {
      if (!ids.includes(m.id)) return false;
      atAck = spooled(spool, "m-b");
      c.kill("SIGKILL");
      return true;
    };
    const gone = new Promise((r) => c.once("exit", r));
    c.kill("SIGTERM");
    await gone;
    t.diagnostic(`確認の時の控え: ${atAck} 件、確認: ${m.acked}、登録: ${b.has(id)}`);
    assert.equal(atAck, 1, "確認より先に控えへ書いていない");
    b.o.onAck = undefined;
    await adopt(spool, b.port);
    assert.equal(spooled(spool, "m-b"), 1);
    assert.equal(b.has(id), false, "登録が残った");
  } finally {
    await b.close();
  }
});

test("後片付け c: broker が応えないまま上限（8 秒）を超える。子は終わり、次の center が引き取る", { timeout: 40_000 }, async (t) => {
  const b = await fakeBroker();
  try {
    const spool = join(mkdtempSync(join(tmpRoot, "c-")), "spool");
    const c = await directChild(b.port, spool);
    const id = b.last();
    record(spool, id, c.pid!, b.port);
    b.buffered(id, "m-c");
    b.o.hang = true;
    const t0 = Date.now();
    c.kill("SIGTERM");
    const ended = await until(() => c.exitCode !== null || c.signalCode !== null, 15_000);
    t.diagnostic(`子が終わった: ${ended}（${Date.now() - t0}ms）`);
    if (!ended) c.kill("SIGKILL");
    assert.ok(ended, "子が終わらない");
    assert.match(readFileSync(join(spool, "exit.log"), "utf8"), /reason=SIGTERM\+timeout/);
    b.o.hang = false;
    assert.equal(await adopt(spool, b.port), "reclaimed");
    assert.equal(spooled(spool, "m-c"), 1);
    assert.equal(b.has(id), false, "登録が残った");
  } finally {
    await b.close();
  }
});
