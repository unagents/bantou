/**
 * 3 つの場面（A: app / center の再起動で起こす・B: スリープからの起床・C: リセッション）の配線。
 * daemon.ts と同じ組み立て（偽の supervisor・本物の SessionManager / InputLock / StartupInput / Resessioner / RestartChecker）で、
 * lock → start に prompt → released で解けて渡し終え、の流れと、失敗・60 秒・3 つ以外の場面を確かめる。
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import { applyHook, onHook } from "./helpers/hook.js";
import { createInputLock } from "../src/input-lock.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createResessioner } from "../src/resession.js";
import { createRestartChecker, RESTART_CHECK_TEXT } from "../src/restart-check.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createStartupInput } from "../src/startup-input.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createJsonListStore } from "../src/store.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(5);
  }
};

let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-startup-wiring-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
});
/** 走っている保存の書き込み（wake が返った後も続く。後片付けの削除と重ならないよう、終わりを待つ）。 */
const savesInFlight = new Set<Promise<unknown>>();
afterEach(async () => {
  // 保存が保存を呼ぶ事があるので、列が空になるまで待つ
  for (let i = 0; i < 50 && savesInFlight.size > 0; i++) await Promise.allSettled([...savesInFlight]);
  await rm(dir, { recursive: true, force: true });
});

function trackSaves<T extends { save(items: never): Promise<void> }>(store: T): T {
  return {
    ...store,
    save: (items: never) => {
      const p = store.save(items);
      savesInFlight.add(p);
      void p.finally(() => savesInFlight.delete(p)).catch(() => {});
      return p;
    },
  };
}

interface Start { name: string; resume: boolean; prompt?: string; lockedAtStart: boolean }

function fakeSupervisor(initial: ProjectConfig[], isLocked: (n: string) => boolean, starts: Start[], ctl: { failFresh: boolean; failAll: boolean; errorFresh?: boolean; noop?: boolean }) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  for (const p of initial) map.set(p.name, mk(p));
  return {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string, o?: { resume?: boolean; prompt?: string }) => {
      starts.push({ name: n, resume: o?.resume === true, ...(o?.prompt !== undefined ? { prompt: o.prompt } : {}), lockedAtStart: isLocked(n) });
      if (ctl.failAll || (ctl.failFresh && o?.resume !== true)) {
        ctl.failFresh = false;
        throw new Error("start 失敗");
      }
      const s = map.get(n)!;
      if (ctl.noop) return { ...s, state: "connected" as const }; // 既に動いている・閉じている途中: 何もせず返る（startedAt は変わらない）
      if (ctl.errorFresh && o?.resume !== true) {
        ctl.errorFresh = false;
        s.state = "error";
        s.lastError = "起動失敗: 指示が長すぎる";
        s.startedAt = "2026-12-07T00:00:00.000Z"; /* 同じ ms に 2 度付いても起動の番号で見分ける */ s.startSeq = (s.startSeq ?? 0) + 1;
        return { ...s };
      }
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = "2026-12-07T00:00:00.000Z"; /* 同じ ms に 2 度付いても起動の番号で見分ける */ s.startSeq = (s.startSeq ?? 0) + 1;
      return { ...s };
    },
    stop: async (n: string) => {
      const s = map.get(n)!;
      s.state = "stopped";
      s.pid = null;
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
}

const savedMk = (name: string, extra: Partial<SavedSession> = {}): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", ...extra });
const BODY = "仕掛かり: テスト";

/** daemon.ts と同じ配線（確認の本文・承認の添え書き・取り出しは差し替え可）。 */
async function daemonLike(saved: SavedSession[], over: { read?: () => Promise<"none" | "missing" | { body: string }>; suffix?: () => { text: string; sent: () => void } | undefined; sessionsFile?: boolean } = {}) {
  if (over.sessionsFile !== false) await writeFile(join(dir, "sessions.json"), JSON.stringify(saved));
  const logs: string[] = [];
  const log = (m: string): void => void logs.push(m);
  const starts: Start[] = [];
  const ctl: { failFresh: boolean; failAll: boolean; errorFresh?: boolean; noop?: boolean } = { failFresh: false, failAll: false };
  const events = createEventHub();
  const inputs: string[] = [];
  const core = { push: () => undefined, input: (_n: string, d: Buffer) => (inputs.push(d.toString()), true) };
  const timers = new Map<string, () => void>();
  const inputLock = createInputLock({
    log,
    onUnlocked: (n, r) => startupInput.onUnlocked(n, r),
    timers: { set: (fn) => { const k = `t${timers.size}`; timers.set(k, fn); return k; }, clear: (h) => void timers.delete(h as string) },
  });
  const startupInput = createStartupInput({ lock: inputLock, log });
  const supervisor = fakeSupervisor(config.projects, inputLock.isLocked, starts, ctl);
  const restartCheck = createRestartChecker({ resessionPending: (n) => res.pending(n), log, ...(over.suffix ? { suffix: over.suffix } : {}) });
  const tracker = createSessionActivityTracker();
  const mgr = createSessionManager({
    config, supervisor, store: trackSaves(createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {})), log, waitMs: 0, events,
    activity: (n, startedAt, running) => tracker.get(n, startedAt, running),
    startup: startupInput,
    restoreStartup: (n) => restartCheck.prepare(n),
    wakeStartup: (n, h) => res.prepareWake(n, h),
  });
  const res = createResessioner({
    info: (n) => mgr.list().find((x) => x.name === n),
    restartFresh: (n, startup) => mgr.restartFresh(n, startup),
    sleepNow: (n, ref) => mgr.sleep(n, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (n, id) => mgr.clearSleepHandoff(n, id),
    saveToMemory: async () => "memory",
    readFromMemory: over.read ?? (async () => ({ body: BODY })),
    firstInputSuffix: over.suffix,
    core,
    dir: join(dir, "handoffs"),
    log,
    defer: (fn) => fn(),
  });
  const savedFile = async (): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  const hook = (n: string, p: Record<string, unknown>): void => {
    applyHook(tracker, n, p, mgr.list().find((x) => x.name === n)?.startedAt ?? null);
    onHook(res, n, p);
  };
  return { mgr, res, hook, inputLock, startupInput, starts, ctl, logs, inputs, timers, savedFile, supervisor };
}

const REF = { id: "c1:h1", stored: "memory" as const };

// ---- A: app / center の再起動で起こす ----

test("A: restore は lock してから start(resume, prompt=確認の本文)。released で解ける。貼り付けの入力・SessionStart 待ちは無い", async () => {
  const d = await daemonLike([savedMk("a")]);
  await d.mgr.restore();
  assert.deepEqual(d.starts, [{ name: "a", resume: true, prompt: RESTART_CHECK_TEXT, lockedAtStart: true }]);
  assert.equal(d.inputLock.isLocked("a"), true);
  assert.equal(d.startupInput.pending("a"), true);
  d.inputLock.unlock("a", "released");
  assert.equal(d.inputLock.isLocked("a"), false);
  assert.equal(d.startupInput.pending("a"), false);
  assert.deepEqual(d.inputs, []);
});

test("A: 承認の添え書きは同じ指示に付き、released で sent。眠っている session は起こさず lock もしない", async () => {
  let sent = 0;
  const d = await daemonLike([savedMk("a"), savedMk("z", { sleeping: true })], { suffix: () => ({ text: "承認の知らせ", sent: () => void sent++ }) });
  await d.mgr.restore();
  assert.equal(d.starts.length, 1);
  assert.equal(d.starts[0]!.prompt, `${RESTART_CHECK_TEXT} 承認の知らせ`);
  assert.equal(d.inputLock.isLocked("z"), false);
  assert.equal(sent, 0);
  d.inputLock.unlock("a", "released");
  assert.equal(sent, 1);
});

test("A: restore の start が失敗したら lock が残らない。失敗した session へも次へも進む", async () => {
  const d = await daemonLike([savedMk("a"), savedMk("b")]);
  d.ctl.failAll = true;
  await d.mgr.restore();
  assert.equal(d.starts.length, 2);
  for (const n of ["a", "b"]) assert.equal(d.inputLock.isLocked(n), false, n);
});

test("A: リセッション待ち（resession.pending）の session には指示も lock も無い。待っていない session には付く（重ねない）", async () => {
  const d = await daemonLike([savedMk("a"), savedMk("b")]);
  await d.res.request("a", "引継ぎ").catch(() => undefined); // info は stopped なので断られ、印は付かない
  const pend = d.res.pending;
  (d.res as { pending: (n: string) => boolean }).pending = (n) => n === "a" || pend(n);
  await d.mgr.restore();
  assert.equal(d.starts.find((s) => s.name === "a")!.prompt, undefined);
  assert.equal(d.inputLock.isLocked("a"), false);
  assert.equal(d.starts.find((s) => s.name === "b")!.prompt, RESTART_CHECK_TEXT);
  assert.ok(d.logs.some((l) => l.includes("リセッション待ち")));
});

test("A: 60 秒で解けた（timeout）時も再送しない。自動の再起動（prompt 無しの start）は supervisor 側で付かない", async () => {
  const d = await daemonLike([savedMk("a")]);
  await d.mgr.restore();
  for (const fn of [...d.timers.values()]) fn(); // 60 秒たった
  assert.equal(d.inputLock.isLocked("a"), false);
  assert.equal(d.starts.length, 1, "もう一度起動して指示を渡す事はしない");
});

// ---- B: スリープからの起床 ----

test("B: wake は取り出して lock → start(prompt=引継ぎの本文, resume 無し)。released で解け、sleepHandoff が外れる。貼り付けは無い", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  assert.equal(d.starts.length, 0, "center の再起動をまたいだ眠りは起こさない");
  await d.mgr.wake("z");
  const st = d.starts[0]!;
  assert.equal(st.resume, false);
  assert.equal(st.lockedAtStart, true);
  assert.ok(st.prompt!.includes("スリープから起こした") && st.prompt!.includes(BODY) && st.prompt!.includes(REF.id));
  assert.deepEqual((await d.savedFile())[0]!.sleepHandoff, REF, "released の前は残す");
  d.inputLock.unlock("z", "released");
  await until(() => d.logs.some((l) => l.includes("スリープの起床の起動の指示が渡った")));
  await until(() => true);
  for (let i = 0; i < 100 && (await d.savedFile())[0]!.sleepHandoff !== undefined; i++) await sleep(5);
  assert.equal((await d.savedFile())[0]!.sleepHandoff, undefined);
  assert.deepEqual(d.inputs, []);
});

test("B: 取り出せない時は『取り出せなかった・理由・置き場』の文を渡す。長すぎる時は同じ置き場で理由だけ『長すぎて渡せなかった』", async () => {
  const d1 = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })], { read: async () => "missing" });
  await d1.mgr.restore();
  await d1.mgr.wake("z");
  const t1 = d1.starts[0]!.prompt!;
  assert.ok(t1.includes("取り出せなかった") && t1.includes("該当の引継ぎが無い") && t1.includes("置き場") && !t1.includes(BODY));
  await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(join(tmpdir(), "center-startup-wiring-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const d2 = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })], { read: async () => ({ body: "あ".repeat(300_000) }) }); // 900000 byte > 800000
  await d2.mgr.restore();
  await d2.mgr.wake("z");
  const t2 = d2.starts[0]!.prompt!;
  assert.ok(t2.includes("取り出せなかった: 長すぎて渡せなかった") && t2.includes("置き場") && t2.length < 1000);
});

test("B: 起動の失敗は眠りに戻し、引継ぎを残し、lock も残さない。次の wake でまた渡せる", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  d.ctl.failFresh = true;
  await assert.rejects(d.mgr.wake("z"), /start 失敗/);
  assert.equal(d.inputLock.isLocked("z"), false);
  const rec = (await d.savedFile())[0]!;
  assert.equal(rec.sleeping, true);
  assert.deepEqual(rec.sleepHandoff, REF);
  await d.mgr.wake("z");
  assert.equal(d.starts.length, 2);
  assert.ok(d.starts[1]!.prompt!.includes(BODY));
});

test("B: 60 秒・確認の画面・login・claude の終了で入力の停止が解けても、結果が決まるまで参照を残す。渡せたか分からない（unknown）時は二重に渡さない（参照を外し、log に 1 行。本文は出さない）", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  for (const reason of ["timeout", "trust", "login", "exited"] as const) {
    await d.mgr.wake("z");
    if (reason === "timeout") for (const fn of [...d.timers.values()]) fn();
    else d.inputLock.unlock("z", reason);
    assert.equal(d.inputLock.isLocked("z"), false);
    await sleep(30);
    assert.equal(d.startupInput.pending("z"), true, reason);
    const rec = (await d.savedFile())[0]!;
    assert.deepEqual(rec.sleepHandoff, REF, reason);
    assert.equal(rec.waking, true, "center が終わっても、次の center が続けられる");
    await d.mgr.sleep("z", { handoff: REF });
    assert.equal((await d.savedFile())[0]!.waking, undefined);
  }

  // 起こす → 10 分書かれない
  await d.mgr.wake("z");
  d.startupInput.finish("z", "unknown");
  for (let i = 0; i < 100 && (await d.savedFile())[0]!.sleepHandoff !== undefined; i++) await sleep(5);
  assert.equal((await d.savedFile())[0]!.sleepHandoff, undefined, "次の起こしで同じ引継ぎをもう一度渡さない");
  const lines = d.logs.filter((l) => l.includes("渡せたか分からない"));
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes(BODY));
  // 次に眠って起こしても、引継ぎは渡さない
  await d.mgr.sleep("z");
  await d.mgr.wake("z");
  assert.equal(d.starts.at(-1)!.prompt, undefined);
});

test("B: 渡らないまま claude が動かなくなった（failed）: 上限（state=error）なら眠りに戻して引継ぎを残し、手で止めた時は止めたまま参照だけ残す", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  await d.mgr.wake("z");
  await d.supervisor.stop("z");
  d.startupInput.finish("z", "failed");
  for (let i = 0; i < 100 && (await d.savedFile())[0]!.waking !== undefined; i++) await sleep(5);
  let rec = (await d.savedFile())[0]!;
  assert.deepEqual([rec.waking, rec.sleeping, rec.sleepHandoff], [undefined, undefined, REF]);

  await d.mgr.sleep("z", { handoff: REF });
  await d.mgr.wake("z");
  const real = d.supervisor.status;
  let stopped = false;
  (d.supervisor as { status: unknown }).status = (n: string) => ({ ...real(n), ...(stopped ? {} : { state: "error" }) });
  const realStop = d.supervisor.stop;
  (d.supervisor as { stop: unknown }).stop = async (n: string) => ((stopped = true), realStop(n));
  d.startupInput.finish("z", "failed");
  for (let i = 0; i < 100 && (await d.savedFile())[0]!.sleeping !== true; i++) await sleep(5);
  rec = (await d.savedFile())[0]!;
  assert.deepEqual([rec.waking, rec.sleeping, rec.sleepHandoff], [undefined, true, REF]);
  assert.equal(d.mgr.list().find((x) => x.name === "z")!.sleeping, true);
});

test("B: 引継ぎが渡る前に center が終わった（waking が残っている）: 次の center は、--continue でなく同じ引継ぎで起こし直す。waking の無い古い参照は使わない", async () => {
  const d = await daemonLike([savedMk("z", { waking: true, sleepHandoff: REF }), savedMk("old", { sleepHandoff: REF }), savedMk("done", { waking: true })]);
  await d.mgr.restore();
  await until(() => d.starts.length === 3);
  const of = (n: string): Start => d.starts.find((s) => s.name === n)!;
  assert.equal(of("z").resume, false);
  assert.ok(of("z").prompt!.includes(BODY) && of("z").lockedAtStart);
  for (const n of ["old", "done"]) assert.deepEqual(of(n), { name: n, resume: true, prompt: RESTART_CHECK_TEXT, lockedAtStart: true });
  d.inputLock.unlock("z", "released");
  for (let i = 0; i < 100 && (await d.savedFile()).find((s) => s.name === "z")!.sleepHandoff !== undefined; i++) await sleep(5);
  const rec = (await d.savedFile()).find((s) => s.name === "z")!;
  assert.deepEqual([rec.waking, rec.sleeping, rec.sleepHandoff], [undefined, undefined, undefined]);
});

test("B: 引継ぎの無い古い眠りの復帰は今のまま（--continue・指示も lock も無い）", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true })]);
  await d.mgr.restore();
  await d.mgr.wake("z");
  assert.deepEqual(d.starts, [{ name: "z", resume: true, lockedAtStart: false }]);
  assert.equal(d.inputLock.isLocked("z"), false);
});

// ---- C: リセッション ----

async function toRestart(d: Awaited<ReturnType<typeof daemonLike>>, name: string): Promise<string> {
  await d.mgr.restore();
  d.inputLock.unlock(name, "released");
  d.starts.length = 0;
  const got = await d.res.request(name, "引継ぎ本文");
  d.hook(name, { hook_event_name: "SessionStart", source: "startup" });
  d.hook(name, { hook_event_name: "Stop" });
  await until(() => d.starts.length > 0 && d.res.pending(name) === false).catch((e) => { throw new Error(d.logs.join(" / ") + String(e)); });
  return got.handoff_id;
}

test("C: restartFresh は lock → start(resume 無し・prompt=引継ぎの本文)。released で解ける。start の後に pending の印は無い", async () => {
  const d = await daemonLike([savedMk("a")]);
  await toRestart(d, "a");
  assert.equal(d.starts.length, 1);
  assert.equal(d.starts[0]!.resume, false);
  assert.equal(d.starts[0]!.lockedAtStart, true);
  assert.ok(d.starts[0]!.prompt!.includes("リセッションで再起動した") && d.starts[0]!.prompt!.includes(BODY));
  assert.equal(d.inputLock.isLocked("a"), true);
  d.inputLock.unlock("a", "released");
  await until(() => d.logs.some((l) => l.includes("リセッションの起動の指示が渡った")));
  assert.deepEqual(d.inputs, []);
});

test("C: 新しい会話の起動に失敗したら、元の会話を --continue で起こす。その起動には引継ぎも lock も無い", async () => {
  const d = await daemonLike([savedMk("a")]);
  await d.mgr.restore();
  d.inputLock.unlock("a", "released");
  d.starts.length = 0;
  d.ctl.failFresh = true;
  await d.res.request("a", "引継ぎ本文");
  d.hook("a", { hook_event_name: "SessionStart", source: "startup" });
  d.hook("a", { hook_event_name: "Stop" });
  await until(() => d.starts.length === 2);
  assert.equal(d.starts[0]!.prompt !== undefined, true);
  assert.deepEqual(d.starts[1], { name: "a", resume: true, lockedAtStart: false });
  assert.equal(d.inputLock.isLocked("a"), false);
});

test("C: 取り出せなかった時・長すぎる時も指示は作られ、起動が止まらない", async () => {
  const d = await daemonLike([savedMk("a")], { read: async () => { throw new Error("接続が詰まった"); } });
  await toRestart(d, "a");
  assert.ok(d.starts[0]!.prompt!.includes("取り出せなかった: 接続が詰まった"));
});

// ---- 3 つ以外 ----

test("3 つ以外（新規作成・手で起動し直す・スリープ→引継ぎ無しの wake）は prompt も lock も無い", async () => {
  const d = await daemonLike([], { sessionsFile: false });
  await d.mgr.restore();
  await d.mgr.create({ name: "n1" });
  await d.mgr.sleep("n1");
  await d.mgr.wake("n1");
  assert.ok(d.starts.length >= 2);
  assert.ok(d.starts.every((s) => s.prompt === undefined && !s.lockedAtStart));
  assert.equal(d.inputLock.isLocked("n1"), false);
});

test("daemon.ts: SessionStart を待つ送り出し（restartCheck.onHook・armWake・onRestoreStart）は配線に無く、指示は startup 経由で渡す", async () => {
  const src = await readFile(join(import.meta.dirname, "../src/daemon.ts"), "utf8");
  for (const gone of ["restartCheck.onHook", "cancelOnSessionEvents", "onRestoreStart", "armWake", "cancelRestartCheck"]) assert.ok(!src.includes(gone), gone);
  for (const want of ["restoreStartup: (name) => restartCheck.prepare(name)", "wakeStartup: (name, handoff) => resession.prepareWake(name, handoff)", "restartFresh: (name, startup) => sessions.restartFresh(name, startup)", "startupInput.pending(name) || resession.pending(name)", "onUnlocked: (name, reason) => startupInput.onUnlocked(name, reason)", "onPromptOutcome: (name, outcome) => startupInput.finish(name, outcome)", "startupPending: (name) => startupInput.pending(name)", "currentVersion: appVersion() ?? UNKNOWN_VERSION"]) assert.ok(src.includes(want), want);
});

test("修正3: start が throw せず state=error で返した時も、眠りに戻し、身代わりを戻し、引継ぎを残す。次の wake でまた渡る", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  d.ctl.errorFresh = true;
  await assert.rejects(d.mgr.wake("z"), /起動失敗/);
  assert.equal(d.inputLock.isLocked("z"), false);
  const rec = (await d.savedFile())[0]!;
  assert.equal(rec.sleeping, true);
  assert.deepEqual(rec.sleepHandoff, REF);
  assert.equal(d.mgr.list().find((x) => x.name === "z")!.sleeping, true);
  await d.mgr.wake("z");
  assert.equal(d.starts.length, 2);
  assert.ok(d.starts[1]!.prompt!.includes(BODY));
});

test("修正5: start が何もせずに返った（既に動いている・閉じている途中）時は、付けた停止をすぐ解き、引継ぎの参照を残す", async () => {
  const d = await daemonLike([savedMk("z", { sleeping: true, sleepHandoff: REF })]);
  await d.mgr.restore();
  d.ctl.noop = true;
  await d.mgr.wake("z");
  assert.equal(d.inputLock.isLocked("z"), false, "60 秒待たずに解ける");
  assert.equal(d.startupInput.pending("z"), false);
  assert.deepEqual((await d.savedFile())[0]!.sleepHandoff, REF, "参照は落ちない");
});
