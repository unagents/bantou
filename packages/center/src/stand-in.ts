/**
 * スリープ中の session の身代わり peer を、center とは別の process で出す。
 *
 * messenger の broker は、同じ pid・host の peer を 1 つだけ保つ（register で同じ pid の古い peer を消す）。
 * 身代わりを center の中に置くと、center 自身の peer と互いに追い出し合い、同名の peer が並ぶ。そのため 1 session = 1 子 process にする。
 * 子は `bantou-center stand-in --name <peer 名>`。peer を登録し、届いた message を 1 行の JSON で stdout に出す。
 * 親（center）の終了（stdin が閉じる）・SIGTERM で peer を外して終わる。
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createBrokerClient, createMessengerClient, loadConfig, resolveBroker } from "@unagents/messenger-client";
import { brokerOptions, type LinkClient, type LinkInbound, type LinkPeer } from "./server-link.js";
import type { Logger } from "./log.js";
import { selfCommand } from "./status-line.js";
import type { NoticeStore } from "./notice-store.js";
import type { StoredRecord } from "./sleep-gate.js";
import { keyHash, messageKey } from "./message-key.js";

export const STAND_IN_USAGE = "usage: bantou-center stand-in --name <peer name> [--broker-url <url>] [--spool-dir <dir>]";

/**
 * 身代わりが受けた message の控え（spool）。子は stdout に出す前に、message 1 件を 1 file（k-<鍵の hash>.json、0600）に残す。
 * file 名は id でなく鍵（id・送り手の id・時刻・本文。message-key.ts）: broker が起き直して id を振り直しても、まだ渡していない前の控えを上書きしない。
 * 途中の版が書いた <id>.json も読む（鍵は中身から作る）。
 * 親（center）は自分の預かりに残し終えてから、その file を消す。center が残す前に落ちても、次の center が file から受け直す。
 * 1 件 1 file にするので、前の子がまだ書いている間に新しい center が読んで消しても、互いの file を壊さない。
 * 書き方は別名に書いて rename（途中で落ちても壊れた file を残さない）。
 */
const SPOOL_FILE = /^(?:\d+|k-[0-9a-f]{32})\.json$/;
/** 控えの file 名（鍵の hash）。 */
export const spoolName = (key: string): string => `k-${keyHash(key)}.json`;
/** 途中の版の file 名（<id>.json）。その版の子が出す行（spool: <id>）を受けた時に消す。 */
const oldSpoolName = (id: number): string => `${String(id).padStart(16, "0")}.json`;
/** 控えの順（書いた順）。同じ ms の中は書いた順に増やす。 */
let spoolSeq = 0;

/** 控えの file 名を、id と中身から作る（spoolWrite が書く名前）。 */
const spoolKey = (id: number, message: unknown): string => messageKey({ ...(message as { from_id?: string; sent_at?: string }), text: String((message as { text?: unknown }).text ?? ""), id });

/** 子側: 1 件を残す（file 名は spoolName(鍵)）。失敗は投げない（log に 1 行。本文は出さない）。 */
export function spoolWrite(dir: string, id: number, message: unknown, err: (l: string) => void): boolean {
  const key = spoolKey(id, message);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.tmp-${process.pid}-${keyHash(key)}`);
    writeFileSync(tmp, JSON.stringify({ id, key, at: Date.now(), seq: spoolSeq++, message }), { mode: 0o600 });
    renameSync(tmp, join(dir, spoolName(key)));
    return true;
  } catch (e) {
    err(`受けた message を控えに残せない: id=${id} key=${keyHash(key)} ${e instanceof Error ? (e as NodeJS.ErrnoException).code ?? e.name : "error"}`);
    return false;
  }
}

/** 控えの 1 件。file = 控えの file 名（消す時に使う）。key = 鍵（中身から作り直す）。 */
export interface SpoolEntry {
  id: number;
  key: string;
  file: string;
  message: LinkInbound;
}

/** 親側: 控えの一覧（書いた順。途中の版の物は先に id の順）。壊れた file は脇へ移し、log に 1 行出す。 */
export function spoolRead(dir: string, log: (l: string) => void): SpoolEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: (SpoolEntry & { at: number; seq: number })[] = [];
  for (const n of names) {
    const m = SPOOL_FILE.exec(n);
    if (!m) continue;
    try {
      const v = JSON.parse(readFileSync(join(dir, n), "utf8")) as { id?: unknown; at?: unknown; seq?: unknown; message?: LinkInbound };
      if (typeof v.id !== "number" || !v.message || typeof v.message.text !== "string") throw new Error("形が違う");
      // 鍵は中身から作り直す（file に書いた鍵は信じない。途中の版の file には無い）
      const key = spoolKey(v.id, v.message);
      out.push({ id: v.id, key, file: n, message: v.message, at: typeof v.at === "number" ? v.at : -1, seq: typeof v.seq === "number" ? v.seq : 0 });
    } catch {
      log(`身代わりの控えの file が壊れている（脇へ移す）: ${n}`);
      try {
        renameSync(join(dir, n), join(dir, `${n}.broken`));
      } catch {
        /* 移せなくても続ける */
      }
    }
  }
  return out.sort((a, b) => a.at - b.at || a.seq - b.seq || a.id - b.id).map(({ at: _a, seq: _s, ...r }) => r);
}

/** 親側: 1 件の控え（file 名）を消す。 */
export function spoolRemove(dir: string, file: string): void {
  try {
    unlinkSync(join(dir, file));
  } catch {
    /* 無ければよい */
  }
}

/** 改名で移した dir（移す元 → 移す先。この process の中だけ）。前の子の記録を、終わり際に移した先で消すのに使う。 */
const movedSpool = new Map<string, string>();
/**
 * 改名: 控えの dir を新しい名前へ移す（新しい名前の側に在れば中身を足す）。移す先に同じ名前の file が在れば上書きしない:
 * 控え（鍵の file 名）は同じ鍵なら同じ message なので移す元を消す。exit.log は移す先に足す。子の登録の記録は登録ごとの file 名なので重ならない。
 */
export function spoolMove(from: string, to: string, log: (l: string) => void): void {
  let names: string[];
  try {
    names = readdirSync(from);
  } catch {
    return;
  }
  try {
    mkdirSync(to, { recursive: true, mode: 0o700 });
    movedSpool.set(from, to);
    for (const n of names) {
      const src = join(from, n);
      // 前の形の記録（child.reg）は、登録ごとの file 名にして移す
      let dst = join(to, n === CHILD_RECORD ? childRecordName(legacyRecordId(src) ?? "") : n);
      if (existsSync(dst)) {
        if (n === EXIT_LOG) {
          appendFileSync(dst, readFileSync(src));
          unlinkSync(src);
          continue;
        }
        if (SPOOL_FILE.test(n) || CHILD_FILE.test(n)) {
          unlinkSync(src);
          continue;
        }
        dst = join(to, `${n}.moved-${Date.now()}`);
      }
      renameSync(src, dst);
    }
    rmSync(from, { recursive: true, force: true });
  } catch (e) {
    log(`身代わりの控えを新しい名前へ移せない: ${e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.name) : "error"}`);
  }
}
function legacyRecordId(file: string): string | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { id?: unknown };
    return typeof v.id === "string" && v.id ? v.id : undefined;
  } catch {
    return undefined;
  }
}

/** session を消した: 控えの dir ごと消す。 */
export function spoolDrop(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 消せなくても削除は続ける */
  }
}

/**
 * 身代わりの子の登録の記録（控えの dir の中の 1 file。0600。token は書かない）。
 * 親は子の ready で書き、子が bye を出して終わったら消す。親（center）が SIGKILL されると残り、次の center が見る:
 * 前の子が死んでいれば、その登録の未読を broker から引き取って控えに書き（鍵の file 名なので、子が終わり際に書いた分と 1 件になる）、登録を外し、記録を消す。
 * 控えの dir の中に置くので、改名（spoolMove）では一緒に移る。file 名は .json で終わらない（控えの一覧に入らない）。
 */
export const CHILD_RECORD = "child.reg";
export interface ChildRecord {
  id: string;
  pid: number;
  brokerUrl?: string;
  startedAt: number;
  /** process の起動の時刻（/proc/<pid>/stat、無い OS では ps の lstart。pid の使い回しを見分ける。読めなければ無い）。 */
  procStart?: string;
}
/** process の起動の時刻（Linux は /proc、無い OS（macOS）は ps の lstart。読めなければ undefined）。 */
export function procStart(pid: number): string | undefined {
  return procStartReader(pid);
}
function readProcStart(pid: number): string | undefined {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, "utf8");
    return s.slice(s.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    /* /proc が無い（macOS）か、pid が無い */
  }
  if (existsSync("/proc/self/stat")) return undefined;
  try {
    // locale に依らない形（LC_ALL=C）。pid が無ければ空か失敗
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env: { PATH: process.env.PATH ?? "/bin:/usr/bin", LC_ALL: "C" }, encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? `ps:${out.replace(/\s+/g, " ")}` : undefined;
  } catch {
    return undefined;
  }
}
let procStartReader: (pid: number) => string | undefined = readProcStart;
/** 起動の時刻を読む所を差し替える（test 用。undefined で元に戻す）。 */
export function setProcStartReader(f?: (pid: number) => string | undefined): void {
  procStartReader = f ?? readProcStart;
}
/** 登録ごとの記録の file 名（登録の id から path に使えない文字を除く。除いた時は、重ならないよう元の id の hash を足す）。 */
export function childRecordName(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_-]/g, "");
  return safe === id && safe ? `child-${safe}.reg` : `child-${safe}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}.reg`;
}
/** 記録の file（登録ごとの file と、前の形の child.reg）。 */
const CHILD_FILE = /^child(?:-[A-Za-z0-9_-]+)?\.reg$/;
export function writeChildRecord(dir: string, r: ChildRecord): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.tmp-reg-${process.pid}`);
    writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 });
    renameSync(tmp, join(dir, childRecordName(r.id)));
  } catch {
    /* 書けなくても続ける（従来どおり、子の exit の引き取りと broker の失効に任せる） */
  }
}
/** dir の全部の記録を読む（file 名と組で）。壊れた file は消す。 */
export function readChildRecords(dir: string, log: (l: string) => void): { file: string; rec: ChildRecord }[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => CHILD_FILE.test(n));
  } catch {
    return [];
  }
  const out: { file: string; rec: ChildRecord }[] = [];
  for (const n of names) {
    let raw: string;
    try {
      raw = readFileSync(join(dir, n), "utf8");
    } catch {
      continue;
    }
    try {
      const v = JSON.parse(raw) as Partial<ChildRecord>;
      if (typeof v.id !== "string" || !v.id || typeof v.pid !== "number" || !Number.isInteger(v.pid) || v.pid <= 0) throw new Error("形が違う");
      out.push({ file: n, rec: { id: v.id, pid: v.pid, startedAt: typeof v.startedAt === "number" ? v.startedAt : 0, ...(typeof v.brokerUrl === "string" ? { brokerUrl: v.brokerUrl } : {}), ...(typeof v.procStart === "string" ? { procStart: v.procStart } : {}) } });
    } catch {
      log("身代わりの子の登録の記録が壊れている（消す）");
      try {
        unlinkSync(join(dir, n));
      } catch {
        /* 無ければよい */
      }
    }
  }
  return out;
}
/** 記録を読む（1 つ目。前からの形）。 */
export function readChildRecord(dir: string, log: (l: string) => void): ChildRecord | undefined {
  return readChildRecords(dir, log)[0]?.rec;
}
/**
 * 登録 id の記録だけを消す（pid を渡した時は、その子の記録の時だけ）。dir に無ければ、この process で改名で移した先を辿って探す。
 */
export function removeChildRecord(dir: string, id: string, pid?: number): void {
  const seen = new Set<string>();
  for (let d: string | undefined = dir; d !== undefined && !seen.has(d); d = movedSpool.get(d)) {
    seen.add(d);
    let hit = false;
    for (const { file, rec } of readChildRecords(d, () => {}))
      if (rec.id === id && (pid === undefined || rec.pid === pid)) {
        hit = true;
        try {
          unlinkSync(join(d, file));
        } catch {
          /* 無ければよい */
        }
      }
    if (hit) return;
  }
}
/** この process の今の子の pid（その登録は引き取りの対象にしない）。 */
const ownChildPids = new Set<number>();
/** 記録の子の様子。dead: pid が無いか、起動の時刻が違う（使い回し）。alive: 起動の時刻が同じ。unknown: pid は在るが、起動の時刻を比べられない。 */
export function childState(r: ChildRecord): "alive" | "dead" | "unknown" {
  try {
    process.kill(r.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return "dead";
  }
  const now = procStart(r.pid);
  if (r.procStart === undefined || now === undefined) return "unknown";
  return now === r.procStart ? "alive" : "dead";
}
/** 記録の子が生きているか（pid が在り、起動の時刻が記録と同じか、比べられない）。 */
export function childAlive(r: ChildRecord): boolean {
  return childState(r) !== "dead";
}

type ReclaimOpts = { env?: NodeJS.ProcessEnv; brokerUrl?: string; log: (l: string) => void };
/** broker から登録 peerId の未読を受け取る（poll と、受け取り済みで未確認の分）。ping は除く。 */
async function takeUnread(peerId: string, o: ReclaimOpts): Promise<{ post: (route: string, body: unknown) => Promise<unknown>; msgs: (LinkInbound & { id: number })[] }> {
  const env = o.env ?? process.env;
  const bopts = brokerOptions(o.brokerUrl, env);
  const cfg = bopts.config ?? loadConfig(env);
  const b = createBrokerClient(cfg.token);
  await resolveBroker(cfg, b, () => {}, bopts.brokers);
  const post = (route: string, body: unknown): Promise<unknown> => b.post(route as "/unregister", body as { id: string });
  const seen = new Set<string>();
  const msgs: (LinkInbound & { id: number })[] = [];
  for (const route of ["/poll-messages", "/get-buffered-messages"]) {
    const r = (await post(route, { id: peerId })) as { messages?: (LinkInbound & { id: number; sent_at?: string })[] } | undefined;
    for (const m of r?.messages ?? []) {
      const k = messageKey(m);
      if (m.mode === "ping" || seen.has(k)) continue;
      seen.add(k);
      msgs.push({ from_id: m.from_id, from_name: m.from_name, text: m.text, mode: m.mode, meta: m.meta ?? null, ...(m.sent_at ? { sent_at: m.sent_at } : {}), id: m.id } as LinkInbound & { id: number });
    }
  }
  return { post, msgs };
}

/** 前の子を待つ上限（ms）。過ぎても生きていれば、登録は外さず、その子が控えに書く分を受ける。 */
export const ORPHAN_WAIT_MS = 3_000;

/**
 * 前の center の子の登録を引き取る（身代わりを起こす前と、center の起動の時）。
 * 記録が無ければ何もしない。前の子が生きていれば短く待つ。死んでいれば、未読を控えに書き（鍵の file 名）、登録を外し、記録を消す。
 * 生きたまま（受信を続けている）なら、登録を外さない（その子が控えに書いた分は、控えの読み直しで受ける）。失敗は投げない。
 */
export async function adoptOrphanChild(dir: string, o: ReclaimOpts & { waitMs?: number; ownPid?: number }): Promise<"none" | "alive" | "reclaimed" | "failed"> {
  const recs = readChildRecords(dir, o.log).filter(({ rec }) => rec.pid !== o.ownPid && !ownChildPids.has(rec.pid));
  if (recs.length === 0) return "none";
  // 登録ごとに並べて行う（待ちの上限は全体で 1 つ）
  const end = Date.now() + (o.waitMs ?? ORPHAN_WAIT_MS);
  const rs = await Promise.all(recs.map(({ rec }) => adoptOne(dir, rec, end, o)));
  return rs.includes("failed") ? "failed" : rs.includes("alive") ? "alive" : "reclaimed";
}
async function adoptOne(dir: string, r: ChildRecord, end: number, o: ReclaimOpts): Promise<"alive" | "reclaimed" | "failed"> {
  while (childAlive(r) && Date.now() < end) await new Promise((res) => setTimeout(res, 100));
  const state = childState(r);
  if (state === "alive") {
    o.log(`前の身代わりの子がまだ生きている（登録は外さない）: pid=${r.pid} id=${r.id}`);
    return "alive";
  }
  if (state === "unknown") {
    // pid は在るが、前の子か別の process か見分けられない: 登録は外さず、未読だけ控えに引き取る（鍵の file 名なので、生きている子が同じ物を書いても 1 件）
    try {
      const { msgs } = await takeUnread(r.id, { ...o, brokerUrl: o.brokerUrl ?? r.brokerUrl });
      for (const m of msgs) {
        const { id, ...message } = m;
        spoolWrite(dir, id, message, o.log);
      }
      o.log(`前の身代わりの子か見分けられない（登録は外さない）。未読 ${msgs.length} 件を引き取った: pid=${r.pid} id=${r.id}`);
    } catch (e) {
      o.log(`前の身代わりの子の未読を引き取れない: id=${r.id} ${e instanceof Error ? e.message : String(e)}`);
    }
    return "alive";
  }
  try {
    const { post, msgs } = await takeUnread(r.id, { ...o, brokerUrl: o.brokerUrl ?? r.brokerUrl });
    let ok = true;
    for (const m of msgs) {
      const { id, ...message } = m;
      if (!spoolWrite(dir, id, message, o.log)) ok = false;
    }
    // 控えに残せなかった時は登録を外さない（broker の失効まで、次の機会に引き取る）
    if (!ok) return "failed";
    await post("/unregister", { id: r.id });
    removeChildRecord(dir, r.id, r.pid);
    o.log(`前の center の身代わりの子の登録を引き取った: 未読 ${msgs.length} 件、登録を外した id=${r.id}`);
    return "reclaimed";
  } catch (e) {
    o.log(`前の center の身代わりの子の登録を引き取れない: id=${r.id} ${e instanceof Error ? e.message : String(e)}`);
    return "failed";
  }
}

/** 控えの dir（state dir の下、peer 名ごと）。 */
export const standInSpoolDir = (root: string, peerName: string): string => join(root, encodeURIComponent(peerName));

/**
 * center の起動の時: 起きている claude の session（身代わりの子が居ない）の控えを、眠っている間の預かり（store）の末尾へ移す。
 * 移した後は、今の預かりの restoreStored と同じ道で、その claude に渡る。身代わりの session と眠っている session は、身代わりの子の起動で受け直すので触らない。
 */
export function adoptAwakeSpools(o: {
  root: string;
  sessions: { name: string; sleeping: boolean; standIn: boolean }[];
  peerName: (name: string) => string;
  store: NoticeStore;
  format: (m: LinkInbound) => string;
  log: (l: string) => void;
}): void {
  const targets = o.sessions.filter((s) => !s.sleeping && !s.standIn);
  if (targets.length === 0) return;
  const stored = new Map(o.store.loadAll().map((r) => [r.session, r.records as StoredRecord[]]));
  for (const s of targets) {
    const dir = standInSpoolDir(o.root, o.peerName(s.name));
    const found = spoolRead(dir, o.log);
    if (found.length === 0) continue;
    // 控えの id を引き継ぐ。移した後、控えを消す前に落ちた物（同じ id が預かりに在る）は 2 度移さない
    const have = stored.get(s.name) ?? [];
    const ids = new Set(have.map((r) => r.id).filter((i): i is string => typeof i === "string"));
    const add = found.filter((r) => !ids.has(r.key)).map((r): StoredRecord => ({ text: o.format(r.message), status: "held", id: r.key }));
    if (add.length > 0) o.store.save(s.name, [...have, ...add]);
    for (const r of found) spoolRemove(dir, r.file);
    o.log(`身代わりの控えに残っていた message を預かりへ移す: session=${s.name} 件数=${found.length}`);
  }
}
const READY = "ready";
const BYE = "bye";
/** ready の後に控えを読み直す時（ms）。前の子（落ちた center の子）が終わるまでに書いた分を拾う。ずっとは見張らない。 */
const RESPOOL_MS = [2_000, 10_000, 30_000, 90_000];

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
export function standInArgs(peerName: string, brokerUrl?: string, spoolDir?: string): string[] {
  return ["stand-in", "--name", peerName, ...(brokerUrl ? ["--broker-url", brokerUrl] : []), ...(spoolDir ? ["--spool-dir", spoolDir] : [])];
}

/** 子の終わり方の log（控えの dir の中。本文は書かない）の大きさの上限（byte）。超えたら古い分を .old へ回す。 */
const EXIT_LOG_MAX = 64 * 1024;
export const EXIT_LOG = "exit.log";
/** 子の終わり方を 1 行残す（時刻、理由、受けた数、控えに書いた数）。失敗は投げない。 */
export function exitLog(dir: string, line: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = join(dir, EXIT_LOG);
    try {
      if (statSync(f).size > EXIT_LOG_MAX) renameSync(f, `${f}.old`);
    } catch {
      /* 無ければよい */
    }
    appendFileSync(f, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {
    /* 残せなくても終わる */
  }
}
/** 走っている身代わりの子を止める（受け取り切って登録を外し、bye を出してから終わる）。cli の親の見張りが呼ぶ。 */
let stopCurrent: ((reason: string) => void) | null = null;
export function stopStandIn(reason: string): void {
  if (stopCurrent) stopCurrent(reason);
  else process.exit(0);
}
/** 子の後片付けの上限（ms）。過ぎたら、終わり方を残して終わる。 */
const STAND_IN_FINISH_MAX_MS = 8_000;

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
  const si = argv.indexOf("--spool-dir");
  const spoolDir = si >= 0 ? argv[si + 1] : undefined;
  // 親が先に落ちて stdout・stderr の pipe が閉じても（EPIPE）、控えに残す前に死なない
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  let received = 0;
  let spooledCount = 0;
  const client = createMessengerClient({
    name,
    summary: standInSummary(hostname()),
    autoStartBroker: false,
    log: (m) => io.err(m),
    ...bopts,
  });
  /** 出した message の鍵（id だけでは見ない: 子が動いている間に broker が起き直すと id を振り直す）。 */
  const emitted = new Set<string>();
  const emit = (m: unknown): void => {
    const msg = m as unknown as LinkInbound & { id: number; sent_at?: string };
    const key = messageKey(msg);
    if (emitted.has(key)) return;
    emitted.add(key);
    const message = { from_id: msg.from_id, from_name: msg.from_name, text: msg.text, mode: msg.mode, meta: msg.meta ?? null, ...(msg.sent_at ? { sent_at: msg.sent_at } : {}) };
    // stdout に出す前に控えに残す（親が受けて残す前に落ちても、次の center が控えから受け直す）
    received++;
    const spooled = spoolDir ? spoolWrite(spoolDir, msg.id, message, io.err) : false;
    if (spooled) spooledCount++;
    try {
      io.out(JSON.stringify({ message, id: msg.id, ...(spooled ? { spool: spoolName(key) } : {}) }));
    } catch {
      /* 親が居ない。控えに在る */
    }
  };
  client.onMessage(emit);
  let broker: ReturnType<typeof createBrokerClient> | null = null;
  // 止める合図の受け手は、broker に登録する前に付ける（ready の直後・登録の途中に止められても、受け取り切って外してから終わる）
  let finishing = false;
  let connected: (ok: boolean) => void = () => {};
  const connecting = new Promise<boolean>((r) => (connected = r));
  const finishLog = (reason: string): void => {
    if (spoolDir) exitLog(spoolDir, `reason=${reason} received=${received} spooled=${spooledCount}`);
  };
  let reason = "-";
  const done = (why = "stop"): void => {
    if (finishing) return;
    finishing = true;
    reason = why;
    // 後片付けが詰まっても、終わり方を残して終わる
    setTimeout(() => {
      finishLog(`${reason}+timeout`);
      process.exit(0);
    }, STAND_IN_FINISH_MAX_MS).unref();
    // 登録の途中なら、登録が済むのを待つ（済まなければ何も残っていない）
    void connecting.then((ok) => {
      if (!ok) {
        finishLog(`${reason}(未登録)`);
        return;
      }
      const id = client.peer.id;
      void shutdownStandIn({
        // checkMessages は poll → handler（= emit）→ 確認まで行い、まだ確認されていない message を返す
        drain: async () => {
          // checkMessages は受け取り済み・未確認の分を確認してから返す。確認より先に控えへ書く（その間に死んでも失わない）
          if (broker && id) {
            const r = (await broker.post("/get-buffered-messages", { id }).catch(() => ({ messages: [] }))) as { messages?: (LinkInbound & { id: number })[] };
            for (const m of r.messages ?? []) if (m.mode !== "ping") emit(m);
          }
          const left = await client.checkMessages();
          for (const m of left) emit(m);
          return left;
        },
        close: () => client.close(),
        leftover: async () => (broker && id ? ((await broker.post("/get-buffered-messages", { id })) as { messages: { id: number }[] }).messages : []),
        emit,
      }).finally(() => {
        finishLog(reason);
        // 終わりの印（これが無く終わった時は、親が登録を外す）
        try {
          io.out(JSON.stringify({ [BYE]: true }));
        } catch {
          /* 親が居ない */
        }
        process.exit(0);
      });
    });
  };
  process.on("SIGTERM", () => done("SIGTERM"));
  process.on("SIGINT", () => done("SIGINT"));
  process.on("SIGHUP", () => done("SIGHUP"));
  // 例外・未処理の拒否でも、受け取り切って登録を外してから終わる（本文は出さない）
  process.on("uncaughtException", (e) => done(`uncaughtException:${(e as NodeJS.ErrnoException)?.code ?? e?.name ?? "error"}`));
  process.on("unhandledRejection", (e) => done(`unhandledRejection:${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.name ?? "error"}`));
  stopCurrent = done;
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
  process.stdin.on("end", () => done("stdin-end"));
  process.stdin.on("close", () => done("stdin-close"));
  process.stdin.resume();
  try {
    await client.connect();
  } catch (e) {
    connected(false);
    if (spoolDir) exitLog(spoolDir, `reason=connect-failed received=0 spooled=0`);
    io.err(`messenger に接続できない: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  connected(true);
  // 古い同名の登録を外してから ready を出す（親は ready の後に名前宛ての message を受け付ける）
  try {
    const cfg = bopts.config ?? loadConfig(process.env);
    broker = createBrokerClient(cfg.token);
    await resolveBroker(cfg, broker, (m) => io.err(m), bopts.brokers);
    const b = broker;
    if (!finishing) await evictStaleSameName((path, body) => b.post(path as "/unregister", body as { id: string }), name, client.peer.id, hostname(), (m) => io.err(m));
  } catch (e) {
    io.err(`古い同名の登録の掃除に失敗: ${e instanceof Error ? e.message : String(e)}`);
  }
  // 登録の id を親に渡す（子が外さずに死んだ時、親がこの id の登録を外す）
  io.out(JSON.stringify({ [READY]: true, id: client.peer.id }));
  return "serving";
}

/** 親（center）側。LinkClient の形で身代わりの子 process を扱う（connect = 子を起動して登録を待つ、close = 子を止める）。 */
export function createProcessStandInClient(
  peerName: string,
  log: Logger,
  opts: { command?: string[]; env?: NodeJS.ProcessEnv; readyTimeoutMs?: number; brokerUrl?: string; spoolDir?: string; respoolMs?: number[]; onSpawn?: (c: ChildProcess) => void } = {},
): LinkClient {
  let child: ChildProcess | null = null;
  const handlers = new Set<(m: LinkInbound) => void | Promise<void>>();
  const spoolDir = opts.spoolDir;
  /** この client で受け渡し済みの message の鍵（控えと stdout の両方から来た時に 1 度にする。id だけでは見ない）。 */
  const handled = new Set<string>();
  /** 受け渡しを 1 列に並べる（控えの分を先に、届いた順に）。 */
  let chain: Promise<void> = Promise.resolve();
  /** file: 控えの file 名（無ければ鍵から作る）。 */
  const hand = (m: LinkInbound, id?: number, file?: string): void => {
    chain = chain.then(async () => {
      const key = id !== undefined ? messageKey({ ...(m as { from_id?: string; sent_at?: string }), text: m.text, id }) : undefined;
      const spoolFile = file ?? (key ? spoolName(key) : undefined);
      if (key !== undefined && handled.has(key)) {
        if (spoolDir && spoolFile) spoolRemove(spoolDir, spoolFile);
        return;
      }
      let ok = true;
      // 控えの id（messenger の message の id）を付けて渡す（預かりの id として引き継ぎ、受け直した物を 2 度預からない）
      const mm = id !== undefined ? ({ ...m, id } as LinkInbound) : m;
      for (const h of handlers)
        await Promise.resolve(h(mm)).catch((e) => {
          ok = false;
          log(`身代わり peer の受信処理が失敗: ${e instanceof Error ? e.message : String(e)}`);
        });
      if (key === undefined) return;
      handled.add(key);
      // 預かりに残し終えてから控えを消す（失敗した時は残し、次に受け直す）
      if (ok && spoolDir && spoolFile) spoolRemove(spoolDir, spoolFile);
    });
  };
  /** 子が登録を外さずに終わった時の後始末（close が待つ）。 */
  let reclaiming: Promise<void> = Promise.resolve();
  /** 子が登録を外さずに終わった（signal・終わりの印が無い）時、その子の登録（ready で受けた id）の未読を引き取ってから外す。 */
  const reclaim = (peerId: string): Promise<void> => {
    const work = (async (): Promise<void> => {
      const env = opts.env ?? process.env;
      const bopts = brokerOptions(opts.brokerUrl, env);
      const cfg = bopts.config ?? loadConfig(env);
      const b = createBrokerClient(cfg.token);
      await resolveBroker(cfg, b, () => {}, bopts.brokers);
      const post = (route: string, body: unknown): Promise<unknown> => b.post(route as "/unregister", body as { id: string });
      const seen = new Set<string>();
      for (const route of ["/poll-messages", "/get-buffered-messages"]) {
        const r = (await post(route, { id: peerId })) as { messages?: (LinkInbound & { id: number; sent_at?: string })[] } | undefined;
        for (const m of r?.messages ?? []) {
          const k = messageKey(m);
          if (m.mode === "ping" || seen.has(k)) continue;
          seen.add(k);
          hand({ from_id: m.from_id, from_name: m.from_name, text: m.text, mode: m.mode, meta: m.meta ?? null, ...(m.sent_at ? { sent_at: m.sent_at } : {}) } as LinkInbound, m.id);
        }
      }
      // 預かりに渡し終えてから外す（外すと broker は未読を捨てる）
      await chain;
      await post("/unregister", { id: peerId });
      if (spoolDir) {
        removeChildRecord(spoolDir, peerId);
      }
      log(`身代わりの子が登録を外さずに終わった。未読 ${seen.size} 件を引き取り、登録を外した: id=${peerId}`);
    })();
    let t: NodeJS.Timeout | undefined;
    return Promise.race([work, new Promise<void>((_, rej) => (t = setTimeout(() => rej(new Error("時間切れ")), 5_000)))])
      .catch((e) => {
        work.catch(() => {});
        log(`身代わりの子の残した登録を外せない: id=${peerId} ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => clearTimeout(t));
  };
  /** ready の後に控えを読み直す時計（前の子が終わり際に書いた分。数回だけ）。 */
  let respool: NodeJS.Timeout[] = [];
  const clearRespool = (): void => {
    for (const t of respool) clearTimeout(t);
    respool = [];
  };
  /** 控えに残っている分（前の center・前の子が残した物）を受け直す。 */
  const replay = (): void => {
    if (!spoolDir || handlers.size === 0) return;
    for (const r of spoolRead(spoolDir, log)) hand(r.message, r.id, r.file);
  };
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
  /** 今の子の登録の id（ready で受けた物）。sleep-gate が、自分の転送が身代わりに落ちたかを見分ける。 */
  let readyId: string | null = null;
  return {
    get peer() {
      return { id: readyId };
    },
    connect: () =>
      (spoolDir ? adoptOrphanChild(spoolDir, { env: opts.env, brokerUrl: opts.brokerUrl, log }) : Promise.resolve("none")).then(() => new Promise<void>((resolve, reject) => {
        replay();
        const [cmd, ...rest] = opts.command
          ? [...opts.command, ...(spoolDir ? ["--spool-dir", spoolDir] : [])]
          : [...selfCommand(), ...standInArgs(peerName, opts.brokerUrl, spoolDir)];
        const c = spawn(cmd, rest, { env: opts.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
        child = c;
        if (c.pid !== undefined) ownChildPids.add(c.pid);
        opts.onSpawn?.(c);
        /** 子の登録の id（ready で受ける）と、子が登録を外し終えた印。 */
        let peerId: string | undefined;
        let bye = false;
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
          let v: { ready?: boolean; bye?: boolean; id?: unknown; message?: LinkInbound; spool?: number | string; reply?: { id: number; ok: boolean; error?: string; peers?: LinkPeer[] } };
          try {
            v = JSON.parse(line) as typeof v;
          } catch {
            return;
          }
          if (v.reply) {
            const w = waiting.get(v.reply.id);
            waiting.delete(v.reply.id);
            if (w) v.reply.ok ? w.resolve(v.reply) : w.reject(new Error(v.reply.error ?? "失敗"));
          } else if (v.bye) bye = true;
          else if (v.ready) {
            if (typeof v.id === "string" && v.id) {
              peerId = v.id;
              readyId = v.id;
              // 登録の記録（この center が SIGKILL されても、次の center が引き取れる）
              if (spoolDir && c.pid !== undefined) {
                const ps = procStart(c.pid);
                writeChildRecord(spoolDir, { id: v.id, pid: c.pid, ...(opts.brokerUrl ? { brokerUrl: opts.brokerUrl } : {}), startedAt: Date.now(), ...(ps ? { procStart: ps } : {}) });
              }
            }
            // 前の子が終わり際に残した分を拾う
            replay();
            clearRespool();
            respool = (opts.respoolMs ?? RESPOOL_MS).map((ms) => {
              const t = setTimeout(() => {
                if (child === c) replay();
              }, ms);
              t.unref();
              return t;
            });
            settle();
          } else if (v.message) {
            // spool: 控えの file 名（途中の版の子は id の数）
            const id = typeof v.id === "number" ? v.id : typeof v.spool === "number" ? v.spool : undefined;
            const file = typeof v.spool === "string" && SPOOL_FILE.test(v.spool) ? v.spool : typeof v.spool === "number" ? oldSpoolName(v.spool) : undefined;
            hand(v.message, id, file);
          }
        });
        c.once("error", (e) => settle(new Error(`身代わりの子 process を起動できない: ${e.message}`)));
        c.once("exit", (code, signal) => {
          if (child === c) child = null;
          if (c.pid !== undefined) ownChildPids.delete(c.pid);
          // 登録を外さずに終わった（signal で終わった・終わりの印が無い）。自分の子の登録だけを外す
          if (peerId && !bye) {
            const id = peerId;
            // 子の最後の行を readline が渡し終えてから
            reclaiming = reclaiming.then(() => new Promise<void>((r) => setImmediate(r))).then(() => (bye ? undefined : reclaim(id)));
          }
          else if (bye && spoolDir && peerId && c.pid !== undefined) removeChildRecord(spoolDir, peerId, c.pid);
          settle(new Error(`身代わりの子 process が終了（code=${code ?? "-"} signal=${signal ?? "-"}）`));
        });
      })),
    close: async () => {
      clearRespool();
      await stop();
      // 子が最後に出した行を readline が渡し終えるのを待つ
      await new Promise<void>((r) => setImmediate(r));
      await reclaiming;
      await chain;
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
