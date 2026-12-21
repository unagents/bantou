/**
 * リセッション（docs/design/resession.md）。偽の claude（pty wrapper の偽物）・本物の supervisor / SessionManager / core / Resessioner /
 * 外部記憶への書き込み・偽の memory で、申告 → 引継ぎの保存 → 再起動 → 引継ぎを引いて続く、を通す。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parseConfig, type Config } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createCenterMemoryEvents } from "../src/memory-events.js";
import { createRemoteControlSupervisor, type ChildLike, type SpawnImpl } from "../src/remote-control.js";
import { ASKING_STALE_MS, createResessioner, firstInputText, RESESSION_DIVIDER, SLEEP_REFUSED_PREFIX, WAKE_DIVIDER, type Resessioner, type ResessionDeps } from "../src/resession.js";
import { MEMORY_BODY_MAX } from "../src/memory.js";
import { canPassPromptAsArg } from "../src/startup-prompt.js";
import type { SessionInfo, SleepHandoffRef } from "../src/sessions.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore } from "../src/store.js";
import { createInputLock, type InputLock } from "../src/input-lock.js";
import { createStartupInput, startupStallReason, STARTUP_STALL_REASON, STARTUP_STALL_TIMEOUT_REASON, type StartupRun } from "../src/startup-input.js";
import { registerSessionTools } from "../src/tools.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyHook, onHook } from "./helpers/hook.js";
import { eventsFromHook } from "../src/agents/claude/hook-events.js";
import { transcriptDir } from "../src/agents/claude/transcript.js";
import { startFakeMemory, type FakeMemory } from "./helpers/fake-memory.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
// 条件が揃えば直ぐ返る上限。全 test を並行で流して遅い時（T7・T14 の待ち）に誤って落ちないよう余裕を持たせる
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

/** 偽の claude を包む pty wrapper。center から来た行を溜め、stop を受けたら止まる。 */
class FakeWrapper extends EventEmitter implements ChildLike {
  pid: number | undefined = 3000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  lines: Record<string, unknown>[] = [];
  private partial = "";
  stdin: Writable = new Writable({
    write: (chunk, _enc, cb) => {
      this.partial += String(chunk);
      const parts = this.partial.split("\n");
      this.partial = parts.pop() ?? "";
      for (const p of parts) {
        const m = JSON.parse(p) as Record<string, unknown>;
        this.lines.push(m);
        if (m.t === "stop") setImmediate(() => this.finish());
      }
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  say(msg: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
  connect(id: string): void {
    this.say({ t: "text", data: `/remote-control is active · https://claude.ai/code/session_${id}\n` });
  }
  finish(): void {
    this.say({ t: "exit", code: 0, signal: null });
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
  inputs(): string[] {
    return this.lines.filter((l) => l.t === "input").map((l) => Buffer.from(l.data as string, "base64").toString());
  }
  stopped(): boolean {
    return this.lines.some((l) => l.t === "stop");
  }
}

let dir: string;
let cfg: Config;
let launches: { args: string[]; child: FakeWrapper }[];
let mem: FakeMemory;
let memDown = false;

interface Rig {
  sup: ReturnType<typeof createRemoteControlSupervisor>;
  /** 「起動の途中で止まった」印の付け外し（on / off）の履歴。 */
  stalls: string[];
  core: ReturnType<typeof createCore>;
  sessions: SessionManager;
  res: Resessioner;
  tracker: ReturnType<typeof createSessionActivityTracker>;
  remote: { running: number; waitingReply: number };
  logs: string[];
  /** supervisor.start の呼び出し（resume の有無・起動の指示）。 */
  starts: { resume: boolean; prompt?: string }[];
  /** 起動直後の入力の停止（実物）。transcript の検知の代わりに、test が unlock(name, "released") を呼ぶ。 */
  inputLock: InputLock;
  /** sessions.events に流れた reason。 */
  published: string[];
  /** 次の「--continue 無しの起動」を 1 回だけ失敗させる（スリープから起こす起動の失敗の test）。 */
  ctl: { failNextFresh: boolean };
  /** 身代わり peer の置き外し（onSleepChange）の履歴。 */
  standIn: string[];
  /** hook を center が受ける順（activity → resession）で流す。 */
  hook: (payload: Record<string, unknown>) => void;
  startedAt: () => string | null;
  close: () => Promise<void>;
}

async function rig(opts: { withMemory?: boolean; failFresh?: boolean; stallMs?: number; onSleepChange?: (n: string, sleeping: boolean) => void | Promise<void> } = {}): Promise<Rig> {
  const withMemory = opts.withMemory !== false;
  const spawnImpl: SpawnImpl = (_cmd, args) => {
    const child = new FakeWrapper();
    launches.push({ args, child });
    return child;
  };
  const logs: string[] = [];
  const stalls: string[] = [];
  const inputLock = createInputLock({ log: (m) => void logs.push(m), onUnlocked: (n, r) => startupInput.onUnlocked(n, r) });
  const startupInput = createStartupInput({ lock: inputLock, log: (m) => void logs.push(m) });
  const core = createCore({ inputLocked: inputLock.isLocked });
  const memoryDef = withMemory ? { type: "http", url: mem.url, headers: { Authorization: `Bearer ${mem.token}` } } : undefined;
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: (m) => void logs.push(m),
    spawnImpl,
    ...(memoryDef ? { memoryOf: () => memoryDef } : {}),
    inputLock,
    ...(opts.stallMs ? { readyTimeoutMs: opts.stallMs } : {}),
    onStartupStallChange: (n, st) => void stalls.push(`${n}:${st.startupStall ? "on" : "off"}`),
    onPromptOutcome: (n, o) => startupInput.finish(n, o),
    wrapper: { core, tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  // --continue 無しの起動（リセッションの新しい会話）だけ失敗させられる supervisor
  const starts: { resume: boolean; prompt?: string }[] = [];
  const ctl = { failNextFresh: false };
  const published: string[] = [];
  const supervisor = {
    ...sup,
    start: async (name: string, o?: { resume?: boolean; prompt?: string }) => {
      starts.push({ resume: o?.resume === true, ...(o?.prompt !== undefined ? { prompt: o.prompt } : {}) });
      if (opts.failFresh && starts.length > 1 && o?.resume !== true) throw new Error("新しい会話で起動できない");
      if (ctl.failNextFresh && o?.resume !== true) {
        ctl.failNextFresh = false;
        throw new Error("新しい会話で起動できない（1 回だけ）");
      }
      return sup.start(name, o);
    },
  };
  const tracker = createSessionActivityTracker();
  const standIn: string[] = [];
  const remote = { running: 0, waitingReply: 0 };
  const sessions = createSessionManager({
    config: cfg,
    supervisor,
    events: { publish: (e: { reason: string }) => void published.push(e.reason) } as never,
    store: createJsonListStore(join(dir, "sessions.json"), () => {}),
    log: (m) => void logs.push(m),
    waitMs: 0,
    activity: (name, startedAt, running) => tracker.get(name, startedAt, running),
    remote: () => ({ ...remote }),
    inputLocked: inputLock.isLocked,
    onSleepChange: (n, sl) => {
      standIn.push(`${n}:${sl}`);
      return opts.onSleepChange?.(n, sl);
    },
    // スリープの起床（daemon.ts と同じ配線）。res は後で作るので、呼ばれる時に参照する
    startup: startupInput,
    wakeStartup: (n, h) => res.prepareWake(n, h),
  });
  const memoryEvents = createCenterMemoryEvents({ memoryOf: () => memoryDef, log: (m) => void logs.push(m) });
  const res: Resessioner = createResessioner({
    info: (name) => sessions.list().find((x) => x.name === name),
    stallReason: (name) => startupStallReason(sup.status(name).startupStall),
    restartFresh: (name, startup) => sessions.restartFresh(name, startup),
    sleepNow: (name, ref) => sessions.sleep(name, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (name, id) => sessions.clearSleepHandoff(name, id),
    saveToMemory: (name, h) => memoryEvents.handoff(name, h, 3000),
    readFromMemory: (name, id) => memoryEvents.readHandoff(name, id, 3000),
    secretsOf: () => [mem.url, `Bearer ${mem.token}`],
    core,
    dir: join(dir, "handoffs"),
    log: (m) => void logs.push(m),
    submitDelayMs: 20,
    startupPending: (n) => startupInput.pending(n),
  });
  const startedAt = (): string | null => sessions.list().find((s) => s.name === "pm1")?.startedAt ?? null;
  return {
    sup, stalls, core, sessions, res, tracker, remote, logs, starts, inputLock, published, standIn, startedAt, ctl,
    // daemon.ts の onHook と同じ順: 作業状態 → resession
    hook: (payload) => {
      applyHook(tracker, "pm1", payload, startedAt());
      onHook(res, "pm1", payload);
      sup.noteEvents("pm1", eventsFromHook(payload, Date.now));
    },
    close: async () => {
      memoryEvents.close();
      await sup.shutdown();
    },
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-resession-"));
  cfg = parseConfig({ conversationView: false, workspace: join(dir, "ws"), remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200, env: { CLAUDE_CONFIG_DIR: join(dir, "cc") } }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  launches = [];
  memDown = false;
  mem = await startFakeMemory();
});
afterEach(async () => {
  await mem.close();
  // 裏の書き込み（sessions.json・handoffs）と競って rmdir が ENOTEMPTY になる事があるので再試行する
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** center が最後に起動へ渡した起動の指示（引数。なければ undefined）。 */
const promptOf = (r: Rig): string | undefined => r.starts.filter((x) => x.prompt !== undefined).at(-1)?.prompt;

const hookOf = (event: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ hook_event_name: event, ...extra });

/** 起動して接続し、利用者の発言で working にする（tool を呼ぶのは turn の中）。 */
async function boot(r: Rig): Promise<FakeWrapper> {
  await r.sessions.create({ name: "pm1" });
  const w = launches[launches.length - 1]!.child;
  w.connect("one");
  await until(() => r.sessions.list()[0]?.state === "connected");
  r.hook(hookOf("SessionStart", { source: "startup" }));
  r.hook(hookOf("UserPromptSubmit", { prompt: "続きをやって" }));
  assert.equal(r.sessions.list()[0]!.activity, "working");
  return w;
}

const HANDOFF = "[引継ぎ]\n仕掛かり: x\n止まっている事: なし\n次の一手: y\n[決定と未決]\nU1 は C\n[今の窓口]\nmaster-cap";

test("tool session_resession（/mcp/session）: 呼び出し元 session を自分として申告し、結果を返す。他の session を指す引数は無い", async () => {
  const calls: string[] = [];
  const server = new McpServer({ name: "t", version: "0" });
  registerSessionTools(server, {
    remotes: {} as never,
    owner: "pm1",
    resession: { request: async (s, h) => (calls.push(`${s}:${h}`), { accepted: true, handoff_id: "h1", stored: "memory", restart: "x" }) },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "c", version: "0" });
  await client.connect(b);
  const tools = (await client.listTools()).tools;
  const t = tools.find((x) => x.name === "session_resession")!;
  assert.deepEqual(Object.keys((t.inputSchema as { properties: object }).properties), ["handoff"]);
  const out = (await client.callTool({ name: "session_resession", arguments: { handoff: "H" } })) as { content: { text: string }[]; isError?: boolean };
  assert.deepEqual(calls, ["pm1:H"]);
  assert.equal(JSON.parse(out.content[0]!.text).handoff_id, "h1");
  // 断られた時は isError
  const server2 = new McpServer({ name: "t", version: "0" });
  registerSessionTools(server2, { remotes: {} as never, owner: "pm1", resession: { request: async () => { throw new Error("断る"); } } });
  const [c, d] = InMemoryTransport.createLinkedPair();
  await server2.connect(c);
  const client2 = new Client({ name: "c", version: "0" });
  await client2.connect(d);
  const bad = (await client2.callTool({ name: "session_resession", arguments: { handoff: "H" } })) as { isError?: boolean };
  assert.equal(bad.isError, true);
  // resession を渡さない構成では tool が出ない
  const server3 = new McpServer({ name: "t", version: "0" });
  registerSessionTools(server3, { remotes: {} as never, owner: "pm1" });
  const [e, f] = InMemoryTransport.createLinkedPair();
  await server3.connect(e);
  const client3 = new Client({ name: "c", version: "0" });
  await client3.connect(f);
  assert.ok(!(await client3.listTools()).tools.some((x) => x.name === "session_resession"));
});

// ---- 再起動の失敗・見送り（本物の SessionManager） ----

// ---- Resessioner の単体（偽の info・保存・再起動。変異で生き残った処理の固定） ----

function unit(over: Partial<ResessionDeps> & { info?: Partial<SessionInfo> | null } = {}) {
  const base = { name: "pm1", state: "connected", sleeping: false, source: "session", activity: "working", remote: { running: 0, waitingReply: 0 } } as unknown as SessionInfo;
  const state = { info: over.info === null ? undefined : ({ ...base, ...(over.info ?? {}) } as SessionInfo), clock: 1_000_000 };
  const logs: string[] = [];
  const inputs: string[] = [];
  const pushed: string[] = [];
  const saves: string[] = [];
  const failures: string[] = [];
  /** sleepNow に渡った引継ぎの参照（引継ぎ無しの眠りは undefined）。 */
  const slept: (SleepHandoffRef | undefined)[] = [];
  let restarts = 0;
  const startups: StartupRun[] = [];
  const res = createResessioner({
    info: () => state.info,
    restartFresh: over.restartFresh ?? (async (_n, startup) => void (restarts++, startup && startups.push(startup))),
    saveToMemory: over.saveToMemory ?? (async (_s, h) => (saves.push(h.id), "memory")),
    readFromMemory: over.readFromMemory ?? (async () => ({ body: HANDOFF })),
    ...(over.secretsOf ? { secretsOf: over.secretsOf } : {}),
    core: { push: (_n, d) => void pushed.push(d.toString()), input: (_n, d) => (inputs.push(d.toString()), true) },
    dir: over.dir ?? join(dir, "unit-handoffs"),
    log: (m) => void logs.push(m),
    now: () => state.clock,
    submitDelayMs: 1,
    defer: (fn) => fn(),
    sleepNow: over.sleepNow ?? (async (_n, ref) => void slept.push(ref)),
    notifySleepFailed: (n, reason) => void failures.push(`${n}:${reason}`),
    ...(over.firstInputSuffix ? { firstInputSuffix: over.firstInputSuffix } : {}),
    ...(over.notify ? { notify: over.notify } : {}),
    ...(over.dropNotice ? { dropNotice: over.dropNotice } : {}),
    ...(over.conversation ? { conversation: over.conversation } : {}),
  });
  return { res, state, logs, inputs, pushed, saves, failures, slept, startups, restarts: () => restarts };
}

test("安全確認: session_create で作った session（source=session）以外・存在しない session は断る。保存しない", async () => {
  const u = unit({ info: { source: "config" } });
  await assert.rejects(u.res.request("pm1", HANDOFF), /session_create で作った session だけ/);
  assert.equal(u.saves.length, 0);
  const none = unit({ info: null });
  await assert.rejects(none.res.request("pm1", HANDOFF), /未定義の session/);
});

test("安全確認: スリープ中・動いていない state（stopped / failed など）は断る。保存しない", async () => {
  const sl = unit({ info: { sleeping: true, state: "stopped" } });
  await assert.rejects(sl.res.request("pm1", HANDOFF), /動いていない/);
  const st = unit({ info: { state: "stopped" } });
  await assert.rejects(st.res.request("pm1", HANDOFF), /動いていない（state=stopped）/);
  const ok = unit({ info: { state: "starting" } });
  await ok.res.request("pm1", HANDOFF);
  assert.equal(sl.saves.length + st.saves.length, 0);
});

test("本文の検査: NUL を含む・長すぎる（MEMORY_BODY_MAX 超）は断る。ちょうど上限は通る。保存しない", async () => {
  const u = unit();
  await assert.rejects(u.res.request("pm1", "a\0b"), /NUL/);
  await assert.rejects(u.res.request("pm1", "あ".repeat(MEMORY_BODY_MAX + 1)), /長すぎる/);
  assert.equal(u.saves.length, 0);
  await u.res.request("pm1", "あ".repeat(MEMORY_BODY_MAX));
  assert.equal(u.saves.length, 1);
});

test("二重申告: 申告前の確認で 2 回目は memory に書かれない（保存は 1 回）", async () => {
  const u = unit();
  await u.res.request("pm1", HANDOFF);
  await assert.rejects(u.res.request("pm1", HANDOFF + "2"), /途中/);
  assert.equal(u.saves.length, 1, "2 回目は保存まで進まない");
});

test("二重申告: 保存の await の間に別の申告が先に印を付けたら、保存後の確認で断る（印は 1 つ）", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const saved: string[] = [];
  const u = unit({ saveToMemory: async (_s, h) => (saved.push(h.id), await gate, "memory") });
  const a = u.res.request("pm1", HANDOFF + "a");
  const b = u.res.request("pm1", HANDOFF + "b");
  await until(() => saved.length === 2); // 申告前の確認はどちらも通っている
  release();
  const rs = await Promise.allSettled([a, b]);
  assert.deepEqual(rs.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((rs.find((x) => x.status === "rejected") as PromiseRejectedResult).reason), /申告済み/);
});

test("保存の間に状況が変わったら（needs-input）、保存後の確認で断る。印は付かない", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const saved: string[] = [];
  const u = unit({ saveToMemory: async (_s, h) => (saved.push(h.id), await gate, "memory") });
  const p = u.res.request("pm1", HANDOFF);
  await until(() => saved.length === 1);
  u.state.info = { ...u.state.info!, activity: "needs-input" } as SessionInfo;
  release();
  await assert.rejects(p, /needs-input/);
  assert.equal(u.res.pending("pm1"), false);
});

test("file にも書けない時: memory に届かなければ断る（引継ぎを失うので）。memory に受理済みなら進める", async () => {
  // dir に file を指して mkdir を失敗させる
  const blocker = join(dir, "blocker");
  await writeFile(blocker, "x");
  const down = unit({ dir: join(blocker, "sub"), saveToMemory: async () => { throw new Error("届かない"); } });
  await assert.rejects(down.res.request("pm1", HANDOFF), /引継ぎを保存できない/);
  assert.equal(down.res.pending("pm1"), false, "断った時は印を付けない");
  const none = unit({ dir: join(blocker, "sub"), saveToMemory: async () => "none" });
  await assert.rejects(none.res.request("pm1", HANDOFF), /引継ぎを保存できない/);
  const ok = unit({ dir: join(blocker, "sub") });
  const got = await ok.res.request("pm1", HANDOFF);
  assert.equal(got.stored, "memory");
  assert.ok(!ok.logs.some((l) => l.includes("file を書けない")), "memory に保存できた時は file に触らない");
});

test("受理の返事: 起動し直す前に別の発言が届いたら見送られる事と、もう一度呼ぶ事が書いてある。見送られた後の呼び直しで 1 回だけ起動し直す", async () => {
  const u = unit();
  const first = await u.res.request("pm1", HANDOFF);
  for (const w of ["turn を終えると center が新しい会話で起動し直す", "別の発言や知らせが届いたら、この受理は見送られている", "応じた後に、もう一度 session_resession を呼ぶ"]) assert.ok(first.restart.includes(w), w);
  onHook(u.res, "pm1", hookOf("UserPromptSubmit")); // 受理の後、turn の終わりの前に別の発言が届く
  assert.equal(u.res.pending("pm1"), false);
  onHook(u.res, "pm1", hookOf("Stop"));
  await sleep(20);
  assert.equal(u.restarts(), 0);
  const second = await u.res.request("pm1", `${HANDOFF} 2 回目`);
  assert.equal(second.restart, first.restart);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.restarts() === 1);
});

test("再起動は SessionStart を待たず、起動の指示（prompt）を restartFresh へ渡す。貼り付けの入力は送らない。再起動が済めば印は無い（pending = false）", async () => {
  const u = unit();
  await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo; // turn が終わった
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.restarts() === 1);
  await until(() => u.res.pending("pm1") === false);
  for (const source of ["startup", "resume", "compact"]) onHook(u.res, "pm1", hookOf("SessionStart", { source }));
  await sleep(30);
  assert.deepEqual(u.inputs, [], "SessionStart を待つ送り出しは無い");
  assert.equal(u.startups.length, 1);
  assert.ok(u.startups[0]!.prompt.includes("仕掛かり: x") && !u.startups[0]!.prompt.includes("mcp__memory__handoff"));
});

test("再起動の途中（取り出し〜起動）は pending = true。済めば false。再起動が投げても印は残らない", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const u = unit({ restartFresh: async () => { await gate; throw new Error("起動できない"); } });
  await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await sleep(20);
  assert.equal(u.res.pending("pm1"), true);
  release();
  await until(() => u.res.pending("pm1") === false);
});

// ---- 保存・取り出し・渡し方（設計 10.2〜10.4。単体） ----

/** 申告 → turn の終わり → 再起動まで進める。 */
async function toRestart(u: ReturnType<typeof unit>, body = HANDOFF, beforeStop?: (id: string) => Promise<void>): Promise<string> {
  const got = await u.res.request("pm1", body);
  await beforeStop?.(got.handoff_id);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.restarts() === 1);
  return got.handoff_id;
}
const promptOf1 = (u: ReturnType<typeof unit>): string => u.startups.at(-1)!.prompt;
const unitFile = (name = "pm1"): string => join(dir, "unit-handoffs", `${name}.json`);

test("保存: memory に受理されたら file を書かない・記録を積まない。memory が none / 投げる時は本文入りで file に書く", async () => {
  const mem1 = unit();
  await mem1.res.request("pm1", HANDOFF);
  await assert.rejects(readFile(unitFile(), "utf8"), /ENOENT/);
  assert.equal(mem1.res.record("pm1"), undefined);

  const none = unit({ saveToMemory: async () => "none" });
  const g1 = await none.res.request("pm1", HANDOFF);
  assert.equal(g1.stored, "file");
  const f1 = JSON.parse(await readFile(unitFile(), "utf8")) as { id: string; session: string; stored: string; body: string };
  assert.deepEqual([f1.id, f1.session, f1.stored, f1.body], [g1.handoff_id, "pm1", "file", HANDOFF]);
  assert.equal(none.res.record("pm1")?.body, HANDOFF);

  const down = unit({ saveToMemory: async () => { throw new Error("届かない"); } });
  const g2 = await down.res.request("pm1", HANDOFF + "2");
  assert.equal(g2.stored, "file");
  assert.equal((JSON.parse(await readFile(unitFile(), "utf8")) as { body: string }).body, HANDOFF + "2", "同じ session の 2 回目の保存は上書き");
});

test("file の置き場: session ごとに別の <dir>/<session>.json。.tmp は残らない", async () => {
  const { readdir } = await import("node:fs/promises");
  const a = unit({ saveToMemory: async () => "none" });
  await a.res.request("pm1", HANDOFF);
  a.state.info = { ...a.state.info!, name: "pm2" } as SessionInfo;
  await a.res.request("pm2", HANDOFF + "b");
  assert.deepEqual((await readdir(join(dir, "unit-handoffs"))).sort(), ["pm1.json", "pm2.json"]);
});

test("取り出し（memory）: 印に本文を持ち越さず、memory から読んだ本文を渡す。読む時は session 名と id", async () => {
  const calls: string[] = [];
  const u = unit({ readFromMemory: async (s, id) => (calls.push(`${s}|${id}`), { body: "MEMORY の本文" }) });
  const id = await toRestart(u);
  assert.deepEqual(calls, [`pm1|${id}`]);
  assert.ok(promptOf1(u).includes("MEMORY の本文"));
  assert.ok(!promptOf1(u).includes("仕掛かり: x"), "request 時の本文は使わない");
  assert.ok(promptOf1(u).includes(`id=${id}`) && promptOf1(u).includes("common の [記録] の順"));
});

test("取り出せなかった（memory）: none / 無い / 投げる / 空。置き場は保存した方（memory）を先に、file は保存していないと書く。file に同じ id があっても読まない（U11 の A）。url・token は理由に出さない", async () => {
  const cases: { name: string; read: () => Promise<"none" | "missing" | { body: string }>; reason: RegExp }[] = [
    { name: "none", read: async () => "none", reason: /設定が無い/ },
    { name: "missing", read: async () => "missing", reason: /該当の引継ぎが無い/ },
    { name: "throw", read: async () => { throw new Error("fetch failed https://mem.example/mcp Bearer SECRET-TOKEN-1"); }, reason: /fetch failed/ },
    { name: "empty", read: async () => ({ body: " " }), reason: /本文が空/ },
  ];
  for (const c of cases) {
    const u = unit({ readFromMemory: c.read, secretsOf: () => ["SECRET-TOKEN-1"] });
    const id = await toRestart(u);
    // 同じ id の file が置き場にあっても、stored = memory の時は読まない
    await mkdir(join(dir, "unit-handoffs"), { recursive: true });
    await writeFile(unitFile(), JSON.stringify({ id, session: "pm1", at: "x", stored: "file", body: "FILE の本文" }));
    const t = promptOf1(u);
    assert.ok(t.includes("取り出せなかった"), c.name);
    assert.match(t, c.reason, c.name);
    assert.ok(!t.includes("FILE の本文") && !t.includes("仕掛かり: x") && !t.includes("--- 引継ぎ ---"), `${c.name}: 本文は渡さない`);
    const place = t.slice(t.indexOf("置き場:"));
    assert.ok(place.indexOf("外部記憶（agent=pm1、eventId=") < place.indexOf("file "), `${c.name}: 保存した方を先`);
    assert.ok(place.includes(`${unitFile()} には保存していない`), c.name);
    assert.ok(!t.includes("SECRET-TOKEN-1") && !t.includes("mem.example"), `${c.name}: 秘密を書かない`);
    assert.ok(!t.includes("mcp__memory__handoff"), c.name);
    await rm(join(dir, "unit-handoffs"), { recursive: true, force: true });
  }
});

test("取り出し（file）: file を読む。process 内の本文には頼らない（file の本文を差し替えると差し替えが渡る）。記録の渡し済みは本文を渡した時だけ", async () => {
  const u = unit({ saveToMemory: async () => "none" });
  const id = await toRestart(u, HANDOFF, async () => {
    const f = JSON.parse(await readFile(unitFile(), "utf8")) as Record<string, unknown>;
    await writeFile(unitFile(), JSON.stringify({ ...f, body: "差し替えた本文" }));
  });
  assert.ok(promptOf1(u).includes("差し替えた本文") && !promptOf1(u).includes("仕掛かり: x"));
  assert.equal(u.res.record("pm1")?.deliveredAt, undefined, "released の前は渡し終えにしない");
  await u.startups[0]!.settle("released");
  await until(() => u.res.record("pm1")?.deliveredAt !== undefined);
  const after = JSON.parse(await readFile(unitFile(), "utf8")) as { id: string; body: string; deliveredAt?: string };
  assert.equal(after.id, id);
  assert.ok(after.deliveredAt, "file は残し deliveredAt を書く（U14 の A）");
});

test("取り出せなかった（file）: id が違う file・読めない file・本文が無い file は使わない。置き場は file を先、外部記憶は保存していないと書く。deliveredAt は書かない", async () => {
  const variants: { name: string; make: (id: string) => string | null; reason: RegExp }[] = [
    { name: "別の id", make: () => JSON.stringify({ id: "c1:old", body: "古い引継ぎ" }), reason: /id が違う/ },
    { name: "壊れた json", make: () => "{not json", reason: /file を読めない/ },
    { name: "file が無い", make: () => null, reason: /file を読めない/ },
    { name: "本文が無い", make: (id) => JSON.stringify({ id }), reason: /本文が無い/ },
  ];
  for (const v of variants) {
    const u = unit({ saveToMemory: async () => "none" });
    await toRestart(u, HANDOFF, async (id) => {
      const content = v.make(id);
      if (content === null) await rm(unitFile());
      else await writeFile(unitFile(), content);
    });
    const t = promptOf1(u);
    assert.match(t, v.reason, v.name);
    assert.ok(t.includes("取り出せなかった") && !t.includes("古い引継ぎ") && !t.includes("仕掛かり: x"), v.name);
    const place = t.slice(t.indexOf("置き場:"));
    assert.ok(place.indexOf(`file ${unitFile()}`) < place.indexOf("外部記憶（agent=pm1、eventId="), v.name);
    assert.ok(place.includes("には保存していない"), v.name);
    await u.startups[0]!.settle("released");
    assert.equal(u.res.record("pm1")?.deliveredAt, undefined, `${v.name}: 本文を渡していない`);
    await rm(join(dir, "unit-handoffs"), { recursive: true, force: true });
  }
});

test("取り出しの結果が来てから起動する（起動の指示は取り出しの後に作る）。取り出しは 1 回。渡し終えは released で 1 回", async () => {
  let release: (b: { body: string }) => void = () => {};
  const gate = new Promise<{ body: string }>((r) => (release = r));
  const reads: string[] = [];
  const u = unit({ readFromMemory: async (_s, id) => (reads.push(id), gate) });
  const got = await u.res.request("pm1", HANDOFF, );
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => reads.length === 1);
  await sleep(40);
  assert.equal(u.restarts(), 0, "取り出しの結果を待つ（上限は memory の読み口が持つ）");
  assert.equal(u.res.pending("pm1"), true);
  release({ body: "遅れて届いた本文" });
  await until(() => u.restarts() === 1);
  assert.ok(promptOf1(u).includes("遅れて届いた本文") && promptOf1(u).includes(got.handoff_id));
  assert.equal(reads.length, 1, "取り出しは 1 回");
  await until(() => u.res.pending("pm1") === false);
});

test("取り出しは投げない: 読む口が例外でも起動の指示は作られ、失敗の旨が入る。再起動は妨げられない", async () => {
  const u = unit({ readFromMemory: async () => { throw new Error("接続が詰まった"); } });
  await toRestart(u);
  assert.ok(promptOf1(u).includes("取り出せなかった: 接続が詰まった"));
  assert.ok(u.logs.some((l) => l.includes("引継ぎを取り出せない")));
});

test("firstInputText: 取り出せた時は本文入りで handoff を引かせる文が無い。取り出せなかった時は 1 行で本文が無い", () => {
  const ok = firstInputText({ id: "c1:x", stored: "memory", session: "s", file: "/d/s.json", result: { ok: true, body: "本文\nA" } });
  assert.ok(ok.includes("引継ぎ（id=c1:x）の本文を渡す") && ok.includes("--- 引継ぎ ---\n本文\nA\n--- ここまで ---"));
  assert.ok(!ok.includes("mcp__memory__handoff") && !ok.includes("自分で"));
  const ng = firstInputText({ id: "c1:x", stored: "file", session: "s", file: "/d/s.json", result: { ok: false, reason: "R" } });
  assert.ok(!ng.includes("\n") && ng.includes("取り出せなかった: R") && ng.includes("本文は渡していない"));
});


// ---- スリープ = 起動しないリセッション（docs/design/sleep-resession.md） ----

const savedFile = async (): Promise<{ name: string; sleeping?: boolean; sleepHandoff?: { id: string; stored: string } }[]> =>
  JSON.parse(await readFile(join(dir, "sessions.json"), "utf8"));
const wakeInputs = (w: FakeWrapper): string[] => w.inputs();
const ASK = "スリープの依頼";

/** 眠らせるところまで通す（turn の終わり → 依頼で引継ぎを頼む → 引継ぎ → Stop で停止）。 */
async function sleepThrough(r: Rig, w: FakeWrapper): Promise<{ id: string; stored: string }> {
  r.hook(hookOf("Stop")); // 作業中は断られるので、turn が終わってから依頼する
  await r.res.requestSleep("pm1");
  await until(() => w.inputs().length === 2);
  r.hook(hookOf("UserPromptSubmit", { prompt: "ask" }));
  const got = await r.res.request("pm1", HANDOFF);
  r.hook(hookOf("Stop", { last_assistant_message: "眠る" }));
  await until(() => r.sessions.list()[0]!.sleeping);
  return { id: got.handoff_id, stored: got.stored };
}

// ---- 参照フォルダ（--add-dir）の確認の画面で止まった起床（実物の supervisor・lock・resession） ----

const ADD_DIR_ASK = "This session hasn't worked here before. Is this a directory you created or one you trust?\n❯ No, exit\n  Yes, add it\n";
const argPrompt = (args: string[]): string | undefined => {
  const d = args.flatMap((a, i) => (a === "--" ? [i] : []));
  return d.length >= 2 ? args[d[1]! + 1] : undefined;
};
/** claude が指示を transcript に書いた事にする。 */
async function writeTranscript(r: Rig, text: string): Promise<void> {
  const t = transcriptDir(r.sessions.list()[0]!.path, { CLAUDE_CONFIG_DIR: join(dir, "cc") });
  await mkdir(t, { recursive: true });
  await appendFile(join(t, "new.jsonl"), `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
}

test("firstInputText: kind=wake は先頭の語が「スリープから起こした」。取り出せなかった時の 1 行も同じ", () => {
  const ok = firstInputText({ id: "c1:x", stored: "memory", session: "s", file: "/d/s.json", result: { ok: true, body: "本文" }, kind: "wake" });
  assert.ok(ok.includes("スリープから起こした") && ok.includes("--- 引継ぎ ---\n本文\n--- ここまで ---") && !ok.includes("リセッションで"));
  const ng = firstInputText({ id: "c1:x", stored: "file", session: "s", file: "/d/s.json", result: { ok: false, reason: "R" }, kind: "wake" });
  assert.ok(ng.includes("スリープから起こした") && ng.includes("取り出せなかった: R") && !ng.includes("\n"));
});

test("firstInputSuffix: リセッションの起動の指示の後ろに足され（別の入力は送らない）、released の後に sent が呼ばれる", async () => {
  let sent = 0;
  const u = unit({ firstInputSuffix: () => ({ text: "[bantou] 承認の台帳に動きがある（id=x）", sent: () => void sent++ }) });
  await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.restarts() === 1);
  assert.equal(sent, 0);
  assert.ok(promptOf1(u).includes("仕掛かり: x") && promptOf1(u).includes("承認の台帳に動きがある（id=x）"));
  await sleep(20);
  assert.equal(sent, 0, "released の前は知らせ済みにしない");
  await u.startups[0]!.settle("released");
  assert.equal(sent, 1);
  assert.deepEqual(u.inputs, [], "知らせのための別の入力は送らない");
});

test("prepareWake: 起動の指示を作れず投げた時は、端末に起こした区切りを積まない（作れた時だけ積む）", async () => {
  const bad = unit({ firstInputSuffix: () => { throw new Error("指示を作れない"); } });
  await assert.rejects(bad.res.prepareWake("pm1", { id: "c1:x", stored: "memory" }), /指示を作れない/);
  assert.deepEqual(bad.pushed, [], "断った時は区切りを残さない");
  const ok = unit();
  await ok.res.prepareWake("pm1", { id: "c1:x", stored: "memory" });
  assert.deepEqual(ok.pushed, [WAKE_DIVIDER]);
});

// ---- スリープに至らなかった時の知らせ（events の sleepFailed）と、asking の期限 ----

const idleUnit = (over: Parameters<typeof unit>[0] = {}) => unit({ ...over, info: { activity: "idle", background: { subagents: 0, tasks: 0 }, ...(over.info ?? {}) } as Partial<SessionInfo> });

test("asking の期限: 依頼の turn が始まらないまま 5 分過ぎたら印が外れ、理由が出る。ちょうどは外れない。外れた後の次の依頼を受け、貼るのは 1 回ずつ", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  assert.equal(u.inputs.length, 2);
  u.state.clock += ASKING_STALE_MS; // ちょうどは古くない
  assert.equal(u.res.pending("pm1"), true);
  await assert.rejects(u.res.requestSleep("pm1"), /すでに.*途中/);
  assert.equal(u.inputs.length, 2, "二重に貼らない");
  assert.deepEqual(u.failures, []);
  u.state.clock += 1;
  assert.equal(u.res.pending("pm1"), false);
  // 取り消す代わりに、center の代替の引継ぎで眠らせる（失敗の知らせは出さない）
  u.res.onEvents("pm1", []);
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
  assert.equal(u.saves.length, 1);
  assert.deepEqual(u.failures, []);
  await sleep(5);
  const again = await u.res.requestSleep("pm1");
  assert.equal(again.pending, true);
  assert.equal(u.inputs.length, 4, "期限切れの後の依頼は新しく貼る");
});

test("asking の期限: 依頼の turn が始まった後（prompted）も期限（5 分）までは待ち、その間に届いた引継ぎは受ける。期限を過ぎたら代替で眠らせる", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  u.state.clock += ASKING_STALE_MS - 1000;
  assert.equal(u.res.pending("pm1"), true);
  await assert.rejects(u.res.requestSleep("pm1"), /すでに.*途中/);
  await u.res.request("pm1", HANDOFF); // 期限の前なら、長い turn の後でも引継ぎを受けられる
  assert.deepEqual(u.failures, []);
  const v = idleUnit();
  await v.res.requestSleep("pm1");
  onHook(v.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  v.state.clock += ASKING_STALE_MS + 1;
  assert.equal(v.res.pending("pm1"), false);
  v.res.onEvents("pm1", []);
  await until(() => v.slept.length === 1);
  assert.equal(v.slept[0]!.fallback, true);
  assert.deepEqual(v.failures, []);
});

test("sleepFailed: 依頼が流れた（引継ぎを渡さず turn が終わった）時に出る。依頼の turn の前の Stop では出ない", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  onHook(u.res, "pm1", hookOf("Stop"));
  assert.deepEqual(u.failures, []);
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  onHook(u.res, "pm1", hookOf("Stop"));
  // 流れた依頼は、center の代替の引継ぎで眠らせる
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
  assert.deepEqual(u.failures, []);
});

test("sleepFailed: Stop で見送った（idle でない）時に出る。sleepNow は呼ばない", async () => {
  let slept = 0;
  const u = idleUnit({ sleepNow: async () => void slept++ });
  await u.res.requestSleep("pm1");
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info!, activity: "working" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await sleep(20);
  assert.equal(slept, 0);
  assert.equal(u.failures.length, 1);
  assert.match(u.failures[0]!, /^pm1:見送った.*turn が終わっていない/);
});

test("sleepFailed: sleepNow が失敗した時に出る。成功した時は出ない", async () => {
  const u = idleUnit({ sleepNow: async () => Promise.reject(new Error("stop できない")) });
  await u.res.requestSleep("pm1");
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  await u.res.request("pm1", HANDOFF);
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.failures.length === 1);
  assert.match(u.failures[0]!, /^pm1:停止に失敗した（stop できない）/);
  const ok = idleUnit();
  await ok.res.requestSleep("pm1");
  onHook(ok.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  await ok.res.request("pm1", HANDOFF);
  onHook(ok.res, "pm1", hookOf("Stop"));
  await sleep(20);
  assert.deepEqual(ok.failures, []);
});

// ---- 期限切れの後に遅れて来た session_resession（restart にしない）・timer・session 削除 ----

const LATE = /期限切れで取り消し済み/;
/** mock timer の下で requestSleep を通す（貼りの間の setTimeout を tick で進める）。 */
const askUnderMock = async (u: ReturnType<typeof idleUnit>): Promise<void> => {
  const p = u.res.requestSleep("pm1");
  mock.timers.tick(5);
  await p;
};

test("期限切れの後に遅れて session_resession が来ても restart の印にしない（断り、1 回だけ。保存もしない）。次の呼びは通常どおり", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  u.state.clock += ASKING_STALE_MS + 1;
  await assert.rejects(u.res.request("pm1", HANDOFF), LATE);
  assert.equal(u.saves.length, 1, "保存は center の代替の引継ぎ 1 つだけ（遅れた申告は保存しない）");
  assert.equal(u.res.pending("pm1"), false);
  await sleep(5);
  onHook(u.res, "pm1", hookOf("Stop"));
  await sleep(20);
  assert.equal(u.restarts(), 0, "restart にならない");
  // 記録は 1 回で消える: 次の申告は restart の通常の流れ
  await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info!, activity: "idle" } as SessionInfo;
  onHook(u.res, "pm1", hookOf("Stop"));
  await until(() => u.restarts() === 1);
});

test("期限切れの記録は、先に hook で期限切れを検出していても残り、次の requestSleep で消える（その後の呼びは眠る側の引継ぎとして受ける）", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  u.state.clock += ASKING_STALE_MS + 1;
  onHook(u.res, "pm1", hookOf("Stop")); // 期限切れを検出（外す。代替の引継ぎで眠らせる）
  await until(() => u.slept.length === 1);
  assert.deepEqual(u.failures, []);
  await sleep(5);
  await u.res.requestSleep("pm1"); // 記録が消える
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
  const r = await u.res.request("pm1", HANDOFF);
  assert.match(r.restart, /眠らせる/);
});

test("期限切れの記録は UserPromptSubmit で消える。通常の restart の流れ（記録なし）は変わらない", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  u.state.clock += ASKING_STALE_MS + 1;
  onHook(u.res, "pm1", hookOf("Stop")); // 外れる
  onHook(u.res, "pm1", hookOf("UserPromptSubmit", { prompt: "別の入力" }));
  const r = await u.res.request("pm1", HANDOFF);
  assert.match(r.restart, /起動し直す/);
});

test("session 削除（forget）で印・取り消し記録・期限の timer が消え、削除済みの session へ sleepFailed を出さない", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const u = idleUnit();
    await askUnderMock(u);
    u.res.forget("pm1");
    assert.equal(u.res.pending("pm1"), false);
    u.state.clock += ASKING_STALE_MS * 2;
    mock.timers.tick(ASKING_STALE_MS + 2000);
    assert.deepEqual(u.failures, [], "timer も止まっている");
    // 取り消し記録も消える
    const v = idleUnit();
    await askUnderMock(v);
    v.state.clock += ASKING_STALE_MS + 1;
    onHook(v.res, "pm1", hookOf("Stop"));
    v.res.forget("pm1");
    const r = await v.res.request("pm1", HANDOFF);
    assert.match(r.restart, /起動し直す/);
    // 削除済み（info が無い）session には出さない
    const w = idleUnit();
    await askUnderMock(w);
    w.state.info = undefined;
    w.state.clock += ASKING_STALE_MS + 1;
    onHook(w.res, "pm1", hookOf("Stop"));
    assert.deepEqual(w.failures, []);
  } finally {
    mock.timers.reset();
  }
});

test("asking の期限の timer: 5 分を超えると自分で印を外し sleepFailed を出す。引継ぎを受けて印が替わると止まる", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const u = idleUnit();
    await askUnderMock(u);
    mock.timers.tick(ASKING_STALE_MS - 1000);
    assert.deepEqual(u.failures, []);
    u.state.clock += ASKING_STALE_MS + 1; // now と timer は同じ時間で進める
    mock.timers.tick(2000);
    assert.equal(u.res.pending("pm1"), false);
    mock.timers.reset();
    await until(() => u.slept.length === 1);
    assert.equal(u.slept[0]!.fallback, true, "timer の期限切れは代替の引継ぎで眠らせる");
    assert.deepEqual(u.failures, []);
    mock.timers.enable({ apis: ["setTimeout"] });
    await assert.rejects(u.res.request("pm1", HANDOFF), LATE);
    // 引継ぎを受けた後は timer が出さない
    const v = idleUnit();
    await askUnderMock(v);
    onHook(v.res, "pm1", hookOf("UserPromptSubmit", { prompt: "ask" }));
    await v.res.request("pm1", HANDOFF);
    v.state.clock += ASKING_STALE_MS * 3;
    mock.timers.tick(ASKING_STALE_MS * 3);
    assert.deepEqual(v.failures, []);
    assert.equal(v.res.pending("pm1"), true);
  } finally {
    mock.timers.reset();
  }
});

test("codex: 利用者の発言は user-message で届く。依頼の turn の発言で prompted になり、引継ぎ無しの turn の終わりで流れる。発言の前の turn の終わりでは流れない（claude と同じ順）", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 1, outcome: "complete", lastMessage: null }]);
  assert.deepEqual(u.failures, [], "依頼の発言の前の turn の終わりでは外さない");
  u.res.onEvents("pm1", [{ type: "turn-started", at: 2 }, { type: "user-message", at: 3, text: "[bantou] スリープの依頼。引継ぎを渡す" }]);
  assert.equal(u.res.pending("pm1"), true);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 4, outcome: "complete", lastMessage: null }]);
  assert.equal(u.res.pending("pm1"), false);
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
});

test("codex: 依頼より前に渡った別の turn（起動の指示。待機中と見えた後に遅れて始まる）の発言と終わりでは、依頼は流れない。依頼の発言の後の終わりで流れる", async () => {
  const u = idleUnit();
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", [{ type: "turn-started", at: 1 }, { type: "user-message", at: 2, text: "[bantou] 起動の指示。引継ぎを読む" }]);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 3, outcome: "complete", lastMessage: null }]);
  assert.deepEqual(u.failures, [], "別の turn の終わりで依頼を流さない");
  assert.equal(u.res.pending("pm1"), true);
  u.res.onEvents("pm1", [{ type: "turn-started", at: 4 }, { type: "user-message", at: 5, text: "[bantou] スリープの依頼。引継ぎを渡す" }]);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 6, outcome: "complete", lastMessage: null }]);
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
});

test("裏の作業の数が分からない（backgroundKnown=false）時は、裏の作業が在る時と同じく眠らせず断る。分かっていれば通る", async () => {
  const u = unit({ info: { activity: "idle", background: { subagents: 0, tasks: 0 }, backgroundKnown: false } });
  await assert.rejects(u.res.requestSleep("pm1"), (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX) && /裏の作業が在るか分からない/.test(e.message));
  assert.deepEqual(u.inputs, []);
  u.state.info = { ...u.state.info!, backgroundKnown: true } as SessionInfo;
  await u.res.requestSleep("pm1");
  assert.equal(u.inputs.length > 0, true);
});

// ---- add-startup-waiting-status: 起動の途中で止まった印（確認の画面・60 秒何も無い） ----

const ACCOUNT_SCREEN = "  This session belongs to another account\n\n  Started as    another account\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n";
const ORG_SCREEN = "  This session belongs to another organization\n\n  Started as    another organization\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n    Continue, and don't ask again for acme\n\n  Enter to confirm · Esc to exit\n";
const SECOND_SCREEN = "  ❯ Go Back\n    Continue\n";
const text = (w: FakeWrapper, data: string): void => w.say({ t: "text", data });
const info = (r: Rig) => r.sessions.list().find((s) => s.name === "pm1")!;

test("裏の作業の数が分からない session は、利用者が承知した印（acknowledgeUnknownBackground）がある時だけ眠らせる。作業中・裏の作業が在ると分かっている時は印があっても断る", async () => {
  const u = unit({ info: { activity: "idle", background: { subagents: 0, tasks: 0 }, backgroundKnown: false } });
  await assert.rejects(u.res.requestSleep("pm1", {}), /裏の作業が在るか分からない/);
  await assert.rejects(u.res.requestSleep("pm1", { acknowledgeUnknownBackground: false }), /裏の作業が在るか分からない/);
  assert.deepEqual(u.inputs, []);
  await u.res.requestSleep("pm1", { acknowledgeUnknownBackground: true });
  assert.equal(u.inputs.length > 0, true);
  const w = unit({ info: { activity: "working", background: { subagents: 0, tasks: 0 }, backgroundKnown: false } });
  await assert.rejects(w.res.requestSleep("pm1", { acknowledgeUnknownBackground: true }), /作業中/);
  const b = unit({ info: { activity: "idle", background: { subagents: 1, tasks: 0 }, backgroundKnown: false } });
  await assert.rejects(b.res.requestSleep("pm1", { acknowledgeUnknownBackground: true }), /作業中/);
});

// ---- review (3.1): 起動の途中の印の抜け ----

// ---- review: 60 秒の印の文・消え方・timer の後始末 ----

test("review 3: center が止まる（shutdown）と timer が残らず、上限の時間が過ぎても印は付かない", async () => {
  const r = await rig({ stallMs: 120 });
  await r.sessions.create({ name: "pm1" });
  await r.close();
  await sleep(250);
  assert.deepEqual(r.stalls, []);
  assert.equal(r.sup.status("pm1").startupStall, undefined);
});

// ---- codex（stand-in）: スリープの依頼は端末へ書かず、知らせの道で入れる ----

test("stand-in: スリープの依頼は知らせの道で入れ、端末へ 1 byte も書かない", async () => {
  const notices: string[] = [];
  const u = unit({ info: { activity: "idle", background: { subagents: 0, tasks: 0 }, capabilities: { messenger: "stand-in" } as never, agent: "codex" } as never, notify: (_s: string, t: string) => (notices.push(t), true) });
  const r = await u.res.requestSleep("pm1");
  assert.equal(r.pending, true);
  assert.equal(notices.length, 1);
  assert.deepEqual(u.inputs, [], "端末へ書かない");
});

test("stand-in: 状態不明・起動中・入力待ちは理由を添えて断り、端末にも知らせにも出さない", async () => {
  for (const info of [{ activity: "unknown" }, { activity: "needs-input" }, { activity: "idle", state: "starting" }]) {
    const notices: string[] = [];
    const u = unit({ info: { background: { subagents: 0, tasks: 0 }, capabilities: { messenger: "stand-in" } as never, ...info } as never, notify: (_s: string, t: string) => (notices.push(t), true) });
    await assert.rejects(u.res.requestSleep("pm1"), new RegExp(SLEEP_REFUSED_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.deepEqual(u.inputs, []);
    assert.equal(notices.length, 0);
  }
});

// ---- codex（stand-in）: 印が外れた後の依頼の文（held は捨てる・handed は元の依頼の種類で受ける） ----

const ASK_TEXT = "[bantou] スリープの依頼。引継ぎを渡す";
/** held = 依頼の文がまだ渡っていない（捨てられる）。handed にすると、捨てる口は false を返す（もう渡した）。 */
function standInUnit(opts: { handed: boolean }) {
  const dropped: string[] = [];
  const notices: string[] = [];
  const u = idleUnit({
    info: { capabilities: { messenger: "stand-in" } as never, agent: "codex" } as never,
    notify: (_s: string, t: string) => (notices.push(t), true),
    dropNotice: (s: string) => (dropped.push(s), !opts.handed),
  });
  return { ...u, dropped, notices };
}
const askTurn = (u: ReturnType<typeof standInUnit>, at: number) => u.res.onEvents("pm1", [{ type: "turn-started", at }, { type: "user-message", at: at + 1, text: ASK_TEXT }]);
const endTurn = (u: ReturnType<typeof standInUnit>, at: number) => u.res.onEvents("pm1", [{ type: "turn-ended", at, outcome: "complete", lastMessage: null }]);

test("stand-in 流れた（held のまま）: 印が外れる時に預かった依頼の文を渡さず捨てる。その後の自分からの session_resession はリセッション", async () => {
  const u = standInUnit({ handed: false });
  await u.res.requestSleep("pm1");
  askTurn(u, 1);
  endTurn(u, 3);
  assert.deepEqual(u.dropped, ["pm1"], "依頼の文を捨てる口を呼ぶ");
  assert.equal(u.res.pending("pm1"), false);
  await u.res.request("pm1", HANDOFF);
  endTurn(u, 5);
  await until(() => u.restarts() === 1);
});

test("stand-in 流れた（handed）: 依頼の文は渡った後。印が外れても、その turn の session_resession は眠る依頼として受ける（再起動しない）", async () => {
  const slept: string[] = [];
  const dropped: string[] = [];
  const u = idleUnit({
    info: { capabilities: { messenger: "stand-in" } as never, agent: "codex" } as never,
    notify: () => true,
    dropNotice: (s: string) => (dropped.push(s), false),
    sleepNow: async (s: string) => void slept.push(s),
  });
  await u.res.requestSleep("pm1");
  u.state.clock += ASKING_STALE_MS + 5000; // 時間切れ（依頼の turn はまだ始まっていない）
  u.res.onEvents("pm1", []);
  assert.equal(u.res.pending("pm1"), false, "時間切れで印は外れる");
  assert.deepEqual(dropped, ["pm1"]);
  // 渡した依頼の turn が始まる。agent が引継ぎを渡す
  u.res.onEvents("pm1", [{ type: "turn-started", at: 1 }, { type: "user-message", at: 2, text: ASK_TEXT }]);
  const r = await u.res.request("pm1", HANDOFF);
  assert.equal(r.accepted, true);
  assert.match(r.restart, /眠らせる/);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 4, outcome: "complete", lastMessage: null }]);
  await until(() => slept.length === 1);
  assert.equal(u.restarts(), 0, "リセッションとして再起動しない");
});

test("stand-in 自分から呼ぶ（handed の後でも）: 依頼の turn でない session_resession は、今のまま（リセッション）", async () => {
  const slept: string[] = [];
  const u = idleUnit({
    info: { capabilities: { messenger: "stand-in" } as never, agent: "codex" } as never,
    notify: () => true,
    dropNotice: () => false,
    sleepNow: async (s: string) => void slept.push(s),
  });
  await u.res.requestSleep("pm1");
  u.state.clock += ASKING_STALE_MS + 5000;
  u.res.onEvents("pm1", []);
  // 依頼の turn は始まっていない。別の turn（利用者の発言）で agent が自分から呼ぶ
  u.res.onEvents("pm1", [{ type: "turn-started", at: 1 }, { type: "user-message", at: 2, text: "これを直して" }]);
  await u.res.request("pm1", HANDOFF);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 4, outcome: "complete", lastMessage: null }]);
  await until(() => u.restarts() === 1);
  assert.equal(slept.length, 0);
});

// ---- リセッションの間の身代わり（本物の子 process・登録を外すと未確認の message を消す偽の broker） ----

/** 名前宛ての送りを受ける偽の broker（外すと未読を消す）。登録の時に onRegister を呼ぶ。 */
async function liveBroker(onRegister: (name: string, id: string) => void) {
  const { createServer } = await import("node:http");
  type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1 };
  const peers = new Map<string, { id: string; name: string }>();
  let messages: Msg[] = [];
  let np = 1;
  let nm = 1;
  const register = (name: string): string => {
    const id = `p${np++}`;
    peers.set(id, { id, name });
    onRegister(name, id);
    return id;
  };
  const unregister = (id: string): void => {
    peers.delete(id);
    messages = messages.filter((m) => m.to_id !== id);
  };
  /** 名前宛てに送る（最後に登録した物へ）。宛先が無ければ false（送れない）。 */
  const send = (name: string, text: string): boolean => {
    const to = [...peers.values()].filter((p) => p.name === name).at(-1);
    if (!to) return false;
    messages.push({ id: nm++, from_id: "s", from_name: "sender", to_id: to.id, text, mode: "pull", delivered: 0 });
    return true;
  };
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/register": (b) => ({ id: register(String(b.name ?? "")) }),
    "/heartbeat": (b) => (peers.has(String(b.id)) ? { ok: true } : { ok: false, error: "unknown peer" }),
    "/list-peers": () => [...peers.values()],
    "/poll-messages": (b) => {
      const out = messages.filter((m) => m.to_id === b.id && m.delivered === 0);
      for (const m of out) m.delivered = 1;
      return { messages: out };
    },
    "/acknowledge-messages": (b) => {
      const ids = new Set(b.message_ids as number[]);
      messages = messages.filter((m) => !(m.to_id === b.id && ids.has(m.id)));
      return { ok: true };
    },
    "/get-buffered-messages": (b) => ({ messages: messages.filter((m) => m.to_id === b.id && m.delivered === 1) }),
    "/unregister": (b) => (unregister(String(b.id)), { ok: true }),
  };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") return void res.end(JSON.stringify({ status: "ok", id: "fake" }));
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const h = routes[req.url ?? ""];
      res.end(JSON.stringify(h ? h(body ? JSON.parse(body) : {}) : { ok: false }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as { port: number }).port,
    register,
    unregister,
    send,
    count: (name: string) => [...peers.values()].filter((p) => p.name === name).length,
    /** その登録に積まれた本文（届いた物）。 */
    inbox: (id: string) => messages.filter((m) => m.to_id === id).map((m) => m.text),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}


test("switchRefusal（agent の入れ替え）: 作業中・needs-input・inputLocked・startupStalled・remote・動いていない・未定義・申告の途中は理由を返し、印も変えない。待機中は null", async () => {
  const idle = { activity: "idle", background: { subagents: 0, tasks: 0 } } as Partial<SessionInfo>;
  assert.equal(unit({ info: idle }).res.switchRefusal("pm1"), null);
  assert.match(unit({ info: { ...idle, activity: "working" } }).res.switchRefusal("pm1") ?? "", /作業中は入れ替えられない/);
  assert.match(unit({ info: { ...idle, background: { subagents: 1, tasks: 0 } } }).res.switchRefusal("pm1") ?? "", /作業中/);
  assert.match(unit({ info: { ...idle, activity: "needs-input" } }).res.switchRefusal("pm1") ?? "", /needs-input/);
  assert.ok(unit({ info: { ...idle, inputLocked: true } }).res.switchRefusal("pm1"));
  assert.ok(unit({ info: { ...idle, startupStalled: true } }).res.switchRefusal("pm1"));
  assert.match(unit({ info: { ...idle, remote: { running: 1, waitingReply: 0 } } }).res.switchRefusal("pm1") ?? "", /remote/);
  assert.match(unit({ info: { ...idle, state: "stopped" } as Partial<SessionInfo> }).res.switchRefusal("pm1") ?? "", /動いていない/);
  assert.match(unit({ info: null }).res.switchRefusal("pm1") ?? "", /未定義の session/);
  const u = unit({ info: idle });
  await u.res.request("pm1", HANDOFF);
  assert.equal(u.res.pending("pm1"), true);
  assert.match(u.res.switchRefusal("pm1") ?? "", /リセッション・スリープの途中/);
  assert.equal(u.res.pending("pm1"), true);
});

// ---- B12: 会話の session の起動の指示は最初の発言（引数の上限で切らない） ----

test("B12: 会話の session（conversation が true）は、引数の上限を越える長い引継ぎも切らずに起動の指示にする。印の無い session は今のまま「長すぎて渡せなかった」", async () => {
  // 3 byte の文字 60000 個 = 180000 byte（Linux の 1 引数の上限 131072 を越える。引継ぎの文字数の上限 65536 の内）
  const LONG = "[引継ぎ]\n" + "あ".repeat(60000);
  const conv = unit({ conversation: (s) => s === "pm1", saveToMemory: async () => "none" });
  await toRestart(conv, LONG);
  const p = promptOf1(conv);
  assert.ok(p.includes(LONG), "引継ぎの本文がそのまま入る");
  assert.ok(Buffer.byteLength(p, "utf8") > 131_072);
  assert.equal(conv.logs.some((l) => l.includes("長すぎて引数で渡せない")), false);
  assert.equal(conv.logs.some((l) => l.includes("あああ")), false, "本文を log に出さない");

  const tui = unit({ conversation: () => false, saveToMemory: async () => "none" });
  await toRestart(tui, LONG);
  // 印の無い session の上限は platform ごと（src の canPassPromptAsArg）。引継ぎは最大 65536 文字 = 196608 byte なので、
  // darwin（上限 800000 byte）では引数で渡せる（切られない）。Linux（131072 byte 未満）では切られる。
  if (canPassPromptAsArg(LONG)) {
    assert.equal(promptOf1(tui).includes(LONG), true);
  } else {
    assert.equal(promptOf1(tui).includes(LONG), false);
    assert.match(promptOf1(tui), /長すぎて渡せなかった/);
  }
});
