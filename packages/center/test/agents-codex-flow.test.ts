/**
 * 偽の codex を、実際の pty wrapper・supervisor・sessions・resession・startup-input・input-lock につないで通す（task 4.7）。
 * a. スリープと復帰（引継ぎを受け取った新しい会話で起きる）/ b. リセッション / c. center の再起動（会話の id を指定・状況確認は 1 回だけ）/ d. 起動直後の入力の停止。
 */
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createRestartChecker, RESTART_CHECK_TEXT } from "../src/restart-check.js";
import { createResessioner } from "../src/resession.js";
import { createSessionManager } from "../src/sessions.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createStartupInput } from "../src/startup-input.js";
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`until: タイムアウト（${what}）`);
    await sleep(20);
  }
}
const work = mkdtempSync(join(testTmp(), "tmp-flow-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
const fake = join(work, "fake-codex.mjs");
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fake);
chmodSync(fake, 0o755);
const wrapperPath = ensureWrapperBinary();
const SCENE_ID = "019b7ca9-91ad-7001-8000-000010000000";
// 実行 file は PATH から見つける（登録の確かめも通す）
mkdirSync(join(work, "bin"));
symlinkSync(fake, join(work, "bin", "codex"));
process.env.PATH = `${join(work, "bin")}:${process.env.PATH}`;

/** daemon.ts と同じ組み方（codex の部品だけ偽の実行 file）。同じ state dir で作り直すと center の再起動になる。 */
function build(dir: string, scene: string, sys: { text: string } = { text: "SYS-1" }) {
  const home = join(dir, "home");
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  Object.assign(process.env, { CODEX_HOME: home, FAKE_CODEX_SCENE: scene, FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json") });
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);
  const cfg = parseConfig({ conversationView: false, remoteControl: { restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 400 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const unlocked: string[] = [];
  const outcomes: string[] = [];
  const inputLock = createInputLock({ log, onUnlocked: (n, r) => (unlocked.push(r), startupInput.onUnlocked(n, r)) });
  const startupInput = createStartupInput({ lock: inputLock, log });
  const core = createCore({ inputLocked: inputLock.isLocked });
  const hub = createAgentEventHub();
  const tracker = createSessionActivityTracker();
  const supervisor = createRemoteControlSupervisor({
    config: cfg,
    log,
    adapters: { codex: createCodexAdapter({ intervalMs: 40, log }) },
    executables: { codex: { path: fake, source: "test" } },
    wrapper: { core, tokens: createSessionTokens(), path: wrapperPath, mcpUrl: () => null },
    inputLock,
    systemInstructions: { build: () => sys.text, labels: () => [] },
    onAgentEvents: (n, es) => hub.publish(n, es),
    onPromptOutcome: (n, o) => (outcomes.push(o), startupInput.finish(n, o)),
  });
  const handoffsSaved: string[] = [];
  const restartCheck = createRestartChecker({ resessionPending: (n) => resession.pending(n), log });
  const sessions = createSessionManager({
    config: cfg,
    supervisor,
    store: createJsonListStore(join(stateDir, "sessions.json"), log),
    agentStore: createJsonListStore(join(stateDir, "agent-sessions.json"), log),
    log,
    waitMs: 0,
    startup: startupInput,
    restoreStartup: (n) => restartCheck.prepare(n),
    inputLocked: inputLock.isLocked,
    activity: (n, startedAt, running) => tracker.get(n, startedAt, running),
    wakeStartup: (n, h) => resession.prepareWake(n, h),
  });
  const resession = createResessioner({
    info: (n) => sessions.list().find((x) => x.name === n),
    restartFresh: (n, startup) => sessions.restartFresh(n, startup),
    sleepNow: (n, ref) => sessions.sleep(n, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (n, id) => sessions.clearSleepHandoff(n, id),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core,
    startupPending: (n) => startupInput.pending(n),
    dir: join(stateDir, "handoffs"),
    log,
    submitDelayMs: 10,
    defer: (fn) => setTimeout(fn, 0),
  });
  hub.subscribe((n, es) => {
    const s = sessions.list().find((x) => x.name === n);
    if (s) tracker.applyEvents(n, es, s.startedAt);
    resession.onEvents(n, es);
    for (const ev of es) if (ev.type === "conversation") void sessions.noteConversation(n, ev.conversationId);
  });
  return {
    hub,
    sessions,
    resession,
    supervisor,
    inputLock,
    unlocked,
    outcomes,
    logs,
    handoffsSaved,
    stateDir,
    rec: (): { argv: string[]; pid: number } => JSON.parse(readFileSync(join(dir, "rec.json"), "utf8")),
    state: (n: string) => sessions.list().find((x) => x.name === n),
    close: () => supervisor.shutdown(),
  };
}

const fresh = (n: string) => {
  const dir = mkdtempSync(join(work, `${n}-`));
  const proj = join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  return { dir, proj };
};
const idleReady = async (r: ReturnType<typeof build>, n: string) => {
  await until(() => r.supervisor.status(n).conversationId === SCENE_ID, "会話の id が分かる");
  await until(() => r.state(n)?.state === "connected" && r.state(n)?.activity === "idle", "待機中");
};

test("a. codex: スリープ → 引継ぎを受け取った新しい会話で起きる（前の会話の id を指さない）", { skip: "E2-3 で消す（端末の道）。同じ性質は conversation-resession-b13 の B13 スリープ → 起こし・リセッション、conversation-codex-sessions-x4 の X4 眠り → 起こし（thread/resume）で確かめる" }, async () => {
  const { dir, proj } = fresh("a");
  const r = build(dir, "turn");
  try {
    await r.sessions.create({ name: "sa", path: proj, agent: "codex", permissionMode: "default" });
    await idleReady(r, "sa");
    const first = r.rec();
    // 眠らせる前に引継ぎを頼む（入力に 1 行貼る）。agent が引継ぎを渡すと眠る
    let req = await r.resession.requestSleep("sa").catch(() => undefined);
    for (let i = 0; !req && i < 100; i++) {
      await sleep(100);
      req = await r.resession.requestSleep("sa").catch(() => undefined);
    }
    assert.equal(req?.pending, true);
    await r.resession.request("sa", "HANDOFF-A 続きは X から");
    // agent の turn が終わる（偽の codex は応答しないので、終わりの event を流す）と眠る
    r.hub.publish("sa", [{ type: "turn-ended", at: Date.now(), outcome: "complete", lastMessage: null }]);
    await until(() => r.state("sa")?.sleeping === true, "眠る", 20_000);
    assert.equal(r.state("sa")?.state, "stopped");
    process.env.FAKE_CODEX_SCENE = "turn";
    await r.sessions.wake("sa");
    await until(() => r.outcomes.includes("released"), "引継ぎが渡った");
    const rec = r.rec();
    assert.notEqual(rec.pid, first.pid);
    assert.notEqual(rec.argv[0], "resume", "新しい会話で起きる（前の会話の id を使わない）");
    assert.ok(!rec.argv.includes(SCENE_ID), "前の会話の id を渡さない");
    assert.ok(rec.argv.at(-1)?.includes("HANDOFF-A"), "引継ぎを受け取って起きる");
    assert.equal(r.inputLock.isLocked("sa"), false);
  } finally {
    await r.close();
  }
});

test("b. codex: リセッション → 引継ぎを受け取った新しい会話で起き直す。変えた system 指示がここから効く", { skip: "E2-3 で消す（端末の道）。同じ性質は conversation-resession-b13 の B13 スリープ → 起こし・リセッション、conversation-codex-sessions-x4 の X4 眠り → 起こし（thread/resume）で確かめる" }, async () => {
  const { dir, proj } = fresh("b");
  const sys = { text: "SYS-OLD" };
  const r = build(dir, "turn", sys);
  try {
    await r.sessions.create({ name: "sb", path: proj, agent: "codex", permissionMode: "default" });
    await idleReady(r, "sb");
    assert.ok(r.rec().argv.join("\n").includes("SYS-OLD"));
    const first = r.rec().pid;
    sys.text = "SYS-NEW";
    await until(() => r.state("sb")?.activity === "idle", "待機中");
    await r.resession.request("sb", "HANDOFF-B 次は Y");
    r.hub.publish("sb", [{ type: "turn-ended", at: Date.now(), outcome: "complete", lastMessage: null }]);
    await until(() => r.outcomes.includes("released"), "引継ぎが渡った");
    const rec = r.rec();
    assert.notEqual(rec.pid, first);
    assert.notEqual(rec.argv[0], "resume", "新しい会話");
    assert.ok(rec.argv.at(-1)?.includes("HANDOFF-B"));
    const joined = rec.argv.join("\n");
    assert.ok(joined.includes("SYS-NEW") && !joined.includes("SYS-OLD"), "変えた system 指示が効く");
  } finally {
    await r.close();
  }
});

test("c. codex: center の再起動 → 会話の id を指定して続きで起き、状況確認の指示を 1 回だけ受け取る", { skip: "E2-3 で消す（端末の道）。同じ性質は conversation-resession-b13 の B13 スリープ → 起こし・リセッション、conversation-codex-sessions-x4 の X4 眠り → 起こし（thread/resume）で確かめる" }, async () => {
  const { dir, proj } = fresh("c");
  const r1 = build(dir, "turn");
  await r1.sessions.create({ name: "sc", path: proj, agent: "codex", permissionMode: "default" });
  await until(() => r1.sessions.list().find((x) => x.name === "sc")?.state === "connected", "接続");
  await until(() => r1.logs.some((l) => l.includes("会話の id")) || true, "");
  await sleep(1500);
  await r1.close();
  assert.ok(existsSync(join(dir, "state", "agent-sessions.json")), "codex の記録は agent-sessions.json");
  const saved = JSON.parse(readFileSync(join(dir, "state", "agent-sessions.json"), "utf8")) as { conversationId?: string }[];
  assert.equal(saved[0].conversationId, SCENE_ID, "会話の id を記録した");
  const r2 = build(dir, "turn");
  try {
    await r2.sessions.restore();
    await until(() => r2.outcomes.includes("released"), "状況確認の指示が届いた").catch((e) => { console.log(r2.rec().argv, r2.logs.slice(-12), r2.outcomes); throw e; });
    const rec = r2.rec();
    assert.deepEqual(rec.argv.slice(0, 2), ["resume", SCENE_ID]);
    assert.equal(rec.argv.filter((a) => a === RESTART_CHECK_TEXT).length, 1, "状況確認は 1 回だけ");
    assert.deepEqual(r2.outcomes, ["released"]);
    await sleep(500);
    assert.deepEqual(r2.outcomes, ["released"], "2 回送らない");
  } finally {
    await r2.close();
  }
});

test("d. codex: 起動直後の入力の停止 → 指示が記録に書かれたら解く。許可待ちになったらすぐ解く", { skip: "E2-3 で消す（端末の道）。同じ性質は conversation-resession-b13 の B13 スリープ → 起こし・リセッション、conversation-codex-sessions-x4 の X4 眠り → 起こし（thread/resume）で確かめる" }, async () => {
  const { dir, proj } = fresh("d");
  const r = build(dir, "turn");
  try {
    await r.sessions.create({ name: "sd", path: proj, agent: "codex", permissionMode: "default", start: false });
    let settled = "";
    await r.sessions.restartFresh("sd", { prompt: "PROMPT-D", settle: (o) => void (settled = o) });
    assert.ok(r.inputLock.isLocked("sd"), "center が指示を渡す間は利用者の入力を止める");
    assert.ok(r.supervisor.status("sd").args && !JSON.stringify(r.supervisor.status("sd").args).includes("PROMPT-D"));
    await until(() => r.outcomes.includes("released"), "指示が会話の記録に書かれた");
    assert.equal(r.inputLock.isLocked("sd"), false, "記録で確かめて解く");
    assert.equal(settled, "released");
    assert.ok(r.unlocked.includes("released"));
    // 許可待ちの場面: 指示が書かれる前に許可の画面になっても、入力の停止はすぐ解ける（止めたままにしない）
    await r.supervisor.stop("sd");
    process.env.FAKE_CODEX_SCENE = "permission-allow";
    await r.sessions.restartFresh("sd", { prompt: "PROMPT-D2", settle: () => {} });
    await until(() => r.inputLock.isLocked("sd") === false, "入力の停止が解ける");
  } finally {
    await r.close();
  }
});
