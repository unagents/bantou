// 0.1.81（v0.1.81 = e2d626f）の center に同じ台本（偽の wrapper）を流して取った列（test/fixtures/lifecycle-parity.json）と、今の組み立てを比べる台本。
// 眠る・起きる・リセッション・center の再起動（restore）・起動の失敗・確認の画面・指示が書かれる前の終わり、の 6 つの台本。
// 各台本は「列」を返す: 保存の file（sessions.json）の中身・入力の停止と解除・child へ貼られる入力・起動の引数・events（GET /events と sessionsChanged の元）の順。
// 時刻・token・path・乱数の id は置き換える。dir から modules を取る形にして、0.1.81 の tree と今の tree の両方に同じ台本を流せる（scripts/ ではなく test の helper）。
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";

export interface Mods {
  parseConfig: (raw: unknown, path: string) => any;
  createCore: (o?: any) => any;
  createSessionTokens: () => any;
  createRemoteControlSupervisor: (o: any) => any;
  createSessionManager: (o: any) => any;
  createJsonListStore: (path: string, log: any) => any;
  createEventHub: () => any;
  createInputLock: (o: any) => any;
  createStartupInput: (o: any) => any;
  createResessioner: (o: any) => any;
  /** Stop（turn の終わり）を resession へ渡す。 */
  stopTurn: (resession: any, name: string) => void;
  promptTurn: (resession: any, name: string) => void;
  transcriptDir: (cwd: string, env: any) => string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

class Fake extends EventEmitter {
  pid = 4000;
  stdout = new PassThrough();
  stderr = new PassThrough();
  lines: Record<string, unknown>[] = [];
  constructor(private readonly trace: (e: unknown) => void, private readonly idx: number) {
    super();
  }
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      for (const l of String(chunk).split("\n")) {
        if (!l) continue;
        const m = JSON.parse(l) as Record<string, unknown>;
        this.lines.push(m);
        if (m.t === "input") this.trace({ k: "input", child: this.idx, data: Buffer.from(m.data as string, "base64").toString() });
        else if (m.t === "stop") {
          this.trace({ k: "child-stop", child: this.idx, how: m.how ?? null });
          setImmediate(() => this.finish(143));
        } else this.trace({ k: "child-line", child: this.idx, t: m.t });
      }
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  text(data: string): void {
    this.stdout.write(`${JSON.stringify({ t: "text", data })}\n`);
  }
  finish(code: number): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
}

const CONNECTED = "Remote Control: Connected\nhttps://claude.ai/code/session_abc123\n";

interface Env {
  dir: string;
  trace: unknown[];
  children: Fake[];
  sup: any;
  mgr: any;
  lock: any;
  startup: any;
  resession: any;
  store: any;
  events: any;
  outcomes: string[];
  /** 次の起動の挙動: connect = 接続の画面を出す / trust = 確認の画面だけ / fail = 起動の失敗 / silent = 何も出さない。 */
  mode: { next: ("connect" | "trust" | "fail" | "silent" | "throw")[]; def: "connect" };
  norm: (s: string) => string;
  snapshot: (label: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

async function setup(m: Mods, savedBefore?: unknown[]): Promise<Env> {
  await mkdir(".test-tmp", { recursive: true });
  const dir = resolve(await mkdtemp(join(".test-tmp", "lc-")));
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claudecfg");
  const trace: unknown[] = [];
  const t = (e: unknown) => trace.push(e);
  const cfg = m.parseConfig({ conversationView: false, workspace: join(dir, "ws"), remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200, startTimeoutMs: 1500 }, logDir: join(dir, "logs"), projects: [] }, join(dir, "c.json"));
  const children: Fake[] = [];
  const mode: Env["mode"] = { next: [], def: "connect" };
  const norm = (s: string): string =>
    s
      .split(dir).join("<DIR>")
      .replace(/BANTOU_SESSION_TOKEN=[^"\s]*/g, "TOKEN")
      .replace(/"startedAt":"[^"]*"/g, '"startedAt":"<T>"')
      .replace(/"createdAt":"[^"]*"/g, '"createdAt":"<T>"')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<T>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>")
      .replace(/:handoff:\d+:[0-9a-f]+/g, ":handoff:<N>:<R>")
      .replace(/handoff-\d+-[0-9a-f]+/g, "handoff-<N>-<R>");
  const spawnImpl = (cmd: string, args: string[], o: { cwd: string; env: any }) => {
    if (mode.next[0] === "throw") {
      mode.next.shift();
      t({ k: "spawn-throw", args: args.slice(-2).map((a) => (a.length > 40 ? "<long>" : a)) });
      throw new Error("spawn 失敗");
    }
    const child = new Fake(t, children.length);
    children.push(child);
    const tok = String(o.env.BANTOU_SESSION_TOKEN ?? "");
    t({ k: "launch", child: children.length - 1, cmd, args: args.map((a) => norm(tok ? a.split(tok).join("TOKEN") : a)), cwd: norm(o.cwd) });
    const how = mode.next.shift() ?? mode.def;
    if (how === "fail") setImmediate(() => child.finish(1));
    else if (how === "connect") setTimeout(() => child.text(CONNECTED), 5);
    else if (how === "trust") setTimeout(() => child.text("Accessing workspace:\n ❯ 1. Yes, I trust this folder\n   2. No, exit\n"), 5);
    return child;
  };
  const events = m.createEventHub();
  events.subscribe((e: any) => t({ k: "event", reason: e.reason, name: e.name, ...(e.detail !== undefined ? { detail: e.detail } : {}) }));
  const outcomes: string[] = [];
  const store = m.createJsonListStore(join(dir, "sessions.json"), () => {});
  if (savedBefore) await writeFile(join(dir, "sessions.json"), JSON.stringify(savedBefore.map((s: any) => ({ ...s, path: join(dir, "ws", s.name) }))));
  const rawLock = m.createInputLock({ log: () => {}, onChange: (name: string) => events.publish({ reason: "changed", name }), onUnlocked: (name: string, r: string) => startup.onUnlocked(name, r) });
  const lock = {
    ...rawLock,
    lock: (...a: any[]) => {
      t({ k: "lock", name: a[0], args: a.slice(1).map((x) => (typeof x === "string" ? x : typeof x === "number" ? "n" : typeof x)) });
      return rawLock.lock(...a);
    },
    unlock: (...a: any[]) => {
      t({ k: "unlock", name: a[0], reason: a[1] });
      return rawLock.unlock(...a);
    },
    isLocked: rawLock.isLocked,
  };
  const startup = m.createStartupInput({ lock, log: () => {} });
  const core = m.createCore({ inputLocked: lock.isLocked });
  const sup = m.createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl,
    onAuthChange: (name: string) => events.publish({ reason: "changed", name }),
    inputLock: lock,
    onPromptOutcome: (name: string, o: string) => {
      t({ k: "prompt-outcome", name, outcome: o });
      startup.finish(name, o);
    },
    wrapper: { core, tokens: m.createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const env: Env = { dir, trace, children, sup, mgr: undefined, lock, startup, resession: undefined, store, events, outcomes, mode, norm, snapshot: async () => {}, cleanup: async () => {} };
  const mgr = m.createSessionManager({
    config: cfg,
    events,
    supervisor: sup,
    store,
    log: () => {},
    waitMs: 0,
    startup,
    inputLocked: lock.isLocked,
    activity: () => ({ activity: "idle", activityAt: null, background: { subagents: 0, tasks: 0 } }),
    restoreStartup: (name: string) => ({ prompt: `RESTORE:${name}`, settle: (o: string) => void trace.push({ k: "settle", name, kind: "restore", outcome: o }) }),
    onSleepChange: (name: string, s: boolean) => t({ k: "sleep-change", name, sleeping: s }),
    peerPresent: async () => false,
    wakeStartup: (name: string, h: unknown) => env.resession.prepareWake(name, h),
    onDeleted: (name: string) => env.resession.forget(name),
  });
  const resession = m.createResessioner({
    info: (name: string) => mgr.list().find((x: any) => x.name === name),
    restartFresh: (name: string, s: unknown) => mgr.restartFresh(name, s),
    sleepNow: (name: string, ref?: unknown) => mgr.sleep(name, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (name: string, id: string) => mgr.clearSleepHandoff(name, id),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core,
    startupPending: (name: string) => startup.pending(name),
    notifySleepFailed: (name: string, detail: string) => events.publish({ reason: "sleepFailed", name, detail }),
    dir: join(dir, "handoffs"),
    log: () => {},
    submitDelayMs: 5,
    defer: (fn: () => void) => void setImmediate(fn),
  });
  env.mgr = mgr;
  env.resession = resession;
  env.snapshot = async (label: string) => {
    let saved: string;
    try {
      saved = await readFile(join(dir, "sessions.json"), "utf8");
    } catch {
      saved = "(無し)";
    }
    let parsed: unknown = saved;
    try {
      parsed = JSON.parse(norm(saved));
    } catch {
      // そのまま
    }
    trace.push({ k: "saved", label, sessions: parsed });
  };
  env.cleanup = async () => {
    await sup.shutdown();
    await sleep(30);
    delete process.env.CLAUDE_CONFIG_DIR;
    await rm(dir, { recursive: true, force: true });
  };
  return env;
}

/** child へ貼られた入力などの順を、時刻に依らず安定させるための小さな待ち。 */
const settle = (ms = 150) => sleep(ms);

const finalize = (e: Env): unknown[] => JSON.parse(e.norm(JSON.stringify(e.trace)));

const flat = (v: unknown): string => JSON.stringify(v);

export type Scenario = (m: Mods) => Promise<unknown[]>;

async function withEnv(m: Mods, saved: unknown[] | undefined, fn: (e: Env) => Promise<void>): Promise<unknown[]> {
  const e = await setup(m, saved);
  try {
    await fn(e);
    await settle();
    await e.snapshot("end");
    return finalize(e);
  } finally {
    await e.cleanup();
  }
}

const mkSaved = (name: string, extra: Record<string, unknown> = {}) => ({ name, path: "", permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", ...extra });

export const lifecycleScenarios: Record<string, Scenario> = {
  // a1: 眠る → 起きる（引継ぎ無し）
  "a1 sleep then wake (no handoff)": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      await e.snapshot("created");
      await e.mgr.sleep("pm1");
      await e.snapshot("slept");
      await e.mgr.wake("pm1");
      await settle();
      await e.snapshot("woke");
    }),
  // a2: 引継ぎつきの眠り（session が申告 → Stop で眠る）→ 起きる。引継ぎは file に在る
  "a2 sleep with handoff then wake (handoff fetched)": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      const r = await e.resession.requestSleep("pm1");
      e.trace.push({ k: "requestSleep", result: flat({ ...r, id: "<id>" }) });
      await settle();
      m.promptTurn(e.resession, "pm1");
      await e.resession.request("pm1", "引継ぎの本文\n二行目");
      e.trace.push({ k: "pending", v: e.resession.pending("pm1") });
      m.stopTurn(e.resession, "pm1");
      await until(() => e.mgr.list().find((x: any) => x.name === "pm1")?.sleeping === true);
      await e.snapshot("slept");
      await e.mgr.wake("pm1");
      await settle(300);
      e.lock.unlock("pm1", "released");
      await settle();
      await e.snapshot("woke");
    }),
  // a3: 引継ぎが取り出せない眠り（file を消す）→ 起きる
  "a3 sleep with handoff then wake (handoff unreadable)": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      await e.resession.requestSleep("pm1");
      m.promptTurn(e.resession, "pm1");
      await e.resession.request("pm1", "本文");
      m.stopTurn(e.resession, "pm1");
      await until(() => e.mgr.list().find((x: any) => x.name === "pm1")?.sleeping === true);
      await rm(join(e.dir, "handoffs"), { recursive: true, force: true });
      await e.mgr.wake("pm1");
      await settle(300);
      e.lock.unlock("pm1", "released");
      await settle();
      await e.snapshot("woke");
    }),
  // b: リセッション（申告 → Stop → 新しい会話で起動し直す）。指示が書かれて解ける
  "b resession": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      m.promptTurn(e.resession, "pm1");
      await e.resession.request("pm1", "リセッションの引継ぎ");
      m.stopTurn(e.resession, "pm1");
      await until(() => e.children.length >= 2);
      await settle(300);
      await e.snapshot("restarted");
      e.lock.unlock("pm1", "released");
      await settle();
    }),
  // c1: center の再起動（restore）。眠っている session と、起きていた session
  "c restore (sleeping + awake)": (m) =>
    withEnv(m, [mkSaved("zzz", { sleeping: true }), mkSaved("awake")], async (e) => {
      await e.mgr.restore();
      await settle(300);
      await e.snapshot("restored");
      e.lock.unlock("awake", "released");
      await settle();
    }),
  // c2: 眠りに引継ぎが付いたまま restore → wake
  "c2 restore sleeping with handoff then wake": (m) =>
    withEnv(m, [mkSaved("zzz", { sleeping: true })], async (e) => {
      await e.mgr.restore();
      await e.mgr.wake("zzz");
      await settle(300);
      e.lock.unlock("zzz", "released");
      await settle();
      await e.snapshot("woke");
    }),
  // d: 起動の失敗で眠りに戻る（wake の起動が失敗する）。次の wake は成功
  "d wake start fails back to sleep": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      await e.mgr.sleep("pm1");
      e.mode.next.push("fail", "fail", "fail", "fail");
      let err = "";
      try {
        await e.mgr.wake("pm1");
      } catch (x) {
        err = e.norm(x instanceof Error ? x.message : String(x));
      }
      e.trace.push({ k: "wake-error", err });
      await settle(300);
      await e.snapshot("after-fail");
      e.mode.next.length = 0;
      await e.mgr.wake("pm1");
      await settle();
      await e.snapshot("woke-again");
    }),
  // d2: 起動そのものが投げる（spawn の失敗）。眠りに戻り、エラーを返す。次の wake は成功
  "d2 wake spawn throws back to sleep": (m) =>
    withEnv(m, undefined, async (e) => {
      await e.mgr.create({ name: "pm1" });
      await settle();
      await e.mgr.sleep("pm1");
      e.mode.next.push("throw");
      let err = "";
      try {
        await e.mgr.wake("pm1");
      } catch (x) {
        err = e.norm(x instanceof Error ? x.message : String(x));
      }
      e.trace.push({ k: "wake-error", err });
      await e.snapshot("after-fail");
      await e.mgr.wake("pm1");
      await settle();
      await e.snapshot("woke-again");
    }),
  // e1: 確認の画面で止まる → 答える（利用者の入力）→ 指示が書かれて解ける
  "e1 trust screen answered": (m) =>
    withEnv(m, [mkSaved("awake")], async (e) => {
      e.mode.next.push("trust");
      await e.mgr.restore();
      await settle(300);
      e.trace.push({ k: "locked", v: e.lock.isLocked("awake") });
      e.children[0]!.text(CONNECTED);
      await settle(300);
      e.trace.push({ k: "locked", v: e.lock.isLocked("awake") });
      e.lock.unlock("awake", "released");
      await settle();
      await e.snapshot("end1");
    }),
  // e2: 確認の画面で止まったまま終わる（答えずに claude が終わる）
  "e2 trust screen unanswered then exit": (m) =>
    withEnv(m, [mkSaved("awake")], async (e) => {
      e.mode.next.push("trust");
      await e.mgr.restore();
      await settle(300);
      e.children[0]!.finish(1);
      await settle(600);
      e.trace.push({ k: "locked", v: e.lock.isLocked("awake") });
      await e.snapshot("end1");
    }),
  // f: 指示が書かれる前に claude が終わる → 同じ指示を付けて起こし直す（記録の dir に何も無い）。書かれた後なら付けない
  "f exit before prompt written, restart carries prompt": (m) =>
    withEnv(m, [mkSaved("awake")], async (e) => {
      await e.mgr.restore();
      await settle(300);
      e.children[0]!.finish(1);
      await until(() => e.children.length >= 2);
      await settle(300);
      e.trace.push({ k: "locked", v: e.lock.isLocked("awake") });
      e.lock.unlock("awake", "released");
      await settle();
      await e.snapshot("end1");
    }),
  "f2 exit after prompt written, restart carries no prompt": (m) =>
    withEnv(m, [mkSaved("awake")], async (e) => {
      await e.mgr.restore();
      await settle(300);
      const path = join(e.dir, "ws", "awake");
      const tdir = m.transcriptDir(path, e.children.length ? process.env : process.env);
      await mkdir(tdir, { recursive: true });
      try {
        await writeFile(join(tdir, "t.jsonl"), `${JSON.stringify({ type: "user", message: { content: "RESTORE:awake" } })}\n`);
        e.children[0]!.finish(1);
        await until(() => e.children.length >= 2);
        await settle(300);
      } finally {
        await rm(tdir, { recursive: true, force: true });
      }
      await e.snapshot("end1");
    }),
};
