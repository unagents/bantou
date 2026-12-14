/**
 * 場面の表（部品の単位）ではなく、実際の pty wrapper を通して、偽の codex に画面を出させて確かめる（スリープの断り・眠る・起こす）。
 * a. 信頼の画面 / b. 計画の選択と messenger の message / c. 書きかけと眠り / d. 眠る途中に届いた message。
 * 偽の codex の道具: FAKE_CODEX_UNTIL（場面の途中で止める）・FAKE_CODEX_STDIN_LOG（端末で受け取った byte）・FAKE_CODEX_QUEUE_TURN（codex queue が会話の記録へ turn を足す）。
 */
import { cleanEnv } from "./helpers/center-env.js";
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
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
import { createSleepGate } from "../src/sleep-gate.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { SLEEP_REFUSED_PREFIX } from "../src/resession.js";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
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
function build(dir: string, scene: string, sys: { text: string } = { text: "SYS-1" }, env: Record<string, string> = {}, hooks: { beforeSleepChange?: (sleeping: boolean) => void } = {}) {
  const home = join(dir, "home");
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  Object.assign(process.env, { CODEX_HOME: home, FAKE_CODEX_SCENE: scene, FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json"), FAKE_CODEX_STDIN_LOG: join(dir, "stdin.hex") });
  for (const k of ["FAKE_CODEX_UNTIL", "FAKE_CODEX_QUEUE_TURN", "FAKE_CODEX_QUEUE_TURN_MS"]) delete process.env[k];
  Object.assign(process.env, env);
  // codex queue の子 process は絞った env しか受けない（center の実装どおり）ので、偽の codex へは home の file で伝える
  mkdirSync(home, { recursive: true });
  const q = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("FAKE_CODEX_QUEUE_")));
  if (q.FAKE_CODEX_QUEUE_TURN) writeFileSync(join(home, "fake-queue-turn.json"), JSON.stringify(q));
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
    onSleepChange: (n, sl) => {
      hooks.beforeSleepChange?.(sl);
      return standIn.onSleepChange(n, sl);
    },
    onStopping: (n, v) => standIn.delivery.setStopping(n, v),
    startup: startupInput,
    restoreStartup: (n) => restartCheck.prepare(n),
    inputLocked: inputLock.isLocked,
    activity: (n, startedAt, running) => tracker.get(n, startedAt, running),
    wakeStartup: (n, h) => resession.prepareWake(n, h),
  });
  const infoOf = (n: string) => sessions.list().find((x) => x.name === n);
  const clients = new Map<string, { push: (m: LinkInbound) => void }>();
  const sleepGate = createSleepGate({
    clientFactory: (peer: string): LinkClient => {
      const rec = clients.get(peer) ?? { push: () => {} };
      clients.set(peer, rec);
      return { connect: async () => {}, close: async () => {}, send: async () => {}, listPeers: async () => [{ id: "1", name: peer }], onMessage: (h) => ((rec.push = (m) => void h(m)), () => {}) };
    },
    wake: (n) => sessions.wake(n),
    deliver: async () => ({ ok: true, to: "x" }),
    isSleeping: (n) => infoOf(n)?.sleeping === true,
    deliverAwake: (n, m) => standIn.deliverAwake(n, m),
    peerName: (n) => `${n}-cap`,
    log,
  });
  const standIn = createStandInBridge({
    gate: { sync: (n, sl, o) => sleepGate.sync(n, sl, o), drop: (n) => sleepGate.drop(n) },
    isStandIn: (n) => infoOf(n)?.capabilities?.messenger === "stand-in",
    isSleeping: (n) => infoOf(n)?.sleeping === true,
    stateOf: (n) => infoOf(n)?.activity ?? "unknown",
    enqueue: (n, text, state, o) => supervisor.enqueueNotice(n, text, state, o),
    probe: (n) => supervisor.noticeProbe(n),
    startupPending: (n) => startupInput.pending(n),
    alreadyDelivered: (n, text, conv, since) => supervisor.hasNotice(n, text, conv, since),
    countDelivered: (n, text, conv) => supervisor.beginNotice(n, text, conv),
    wake: (n) => sessions.wake(n),
    log,
  });
  const resession = createResessioner({
    notify: (n, text) => standIn.notify(n, text, { transient: true }),
    stallReason: () => "確認の画面で止まっている",
    info: (n) => sessions.list().find((x) => x.name === n),
    restartFresh: (n, startup) => sessions.restartFresh(n, startup),
    sleepNow: (n, ref) => sessions.sleep(n, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (n, id) => sessions.clearSleepHandoff(n, id),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core,
    startupPending: (n) => startupInput.pending(n),
    onStopping: (n, v) => standIn.delivery.setStopping(n, v),
    dir: join(stateDir, "handoffs"),
    log,
    submitDelayMs: 10,
    defer: (fn) => setTimeout(fn, 0),
  });
  hub.subscribe((n, es) => {
    const s = sessions.list().find((x) => x.name === n);
    if (s) tracker.applyEvents(n, es, s.startedAt);
    resession.onEvents(n, es);
    standIn.onActivity(n);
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
    core,
    standIn,
    stdin: (): string => (existsSync(join(dir, "stdin.hex")) ? Buffer.from(readFileSync(join(dir, "stdin.hex"), "utf8"), "hex").toString("latin1") : ""),
    /** 会話の記録（偽の codex の home の rollout）に、本文が書かれた回数 */
    rolloutCount: (text: string): number => {
      const walk = (d: string): string[] => {
        if (!existsSync(d)) return [];
        return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      };
      return walk(join(home, "sessions")).reduce((n, f) => n + readFileSync(f, "utf8").split(text).length - 1, 0);
    },
    close: async () => {
      await supervisor.shutdown();
      await sleepGate.close();
    },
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


const ack = { acknowledgeUnknownBackground: true };
const refused = (p: Promise<unknown>) => assert.rejects(p, (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX));
/** codex queue を直に流す（利用者が画面で答えた事の代わり。偽の codex が記録へ turn を足す）。 */
const queueDirect = (dir: string, thread: string, text: string): void => {
  execFileSync(fake, ["queue", "--thread", thread, "--message", text], { env: { ...cleanEnv({}), FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_TURN_MS: "100", CODEX_HOME: join(dir, "home") }, timeout: 10_000 });
};

test("live-a. 信頼の画面が出ている時: スリープの依頼は断られ、偽の codex が端末で受け取った byte は 0", { skip: "E2-3 で消す（端末の道）（信頼の画面・計画の選択・入力欄の書きかけ・端末の byte に依る）" }, async () => {
  const { dir, proj } = fresh("la");
  const r = build(dir, "trust", undefined, { FAKE_CODEX_UNTIL: "1000" });
  try {
    await r.sessions.create({ name: "la", path: proj, agent: "codex", permissionMode: "default" });
    await until(() => r.state("la")?.activity === "needs-input" || !!r.supervisor.status("la").startupStall, "信頼の画面");
    await refused(r.resession.requestSleep("la", ack));
    await sleep(600);
    assert.equal(r.stdin().length, 0, "端末へ何も書かれていない");
    assert.equal(r.state("la")?.sleeping, false);
  } finally {
    await r.close();
  }
});

test("live-b. 計画の選択の表示中に messenger の message: その turn の後も断られ、選択は決まらない。利用者が答えた後は眠れる", { skip: "E2-3 で消す（端末の道）（信頼の画面・計画の選択・入力欄の書きかけ・端末の byte に依る）" }, async () => {
  const { dir, proj } = fresh("lb");
  const r = build(dir, "plan", undefined, { FAKE_CODEX_UNTIL: "4000", FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_TURN_MS: "200" });
  try {
    await r.sessions.create({ name: "lb", path: proj, agent: "codex", permissionMode: "default" });
    await until(() => r.state("lb")?.activity === "needs-input", "計画の選択");
    await refused(r.resession.requestSleep("lb", ack));
    r.standIn.deliverAwake("lb", { from_name: "o-cap", text: "hello" });
    // 新しい受け渡しは、待機中でない（選択の表示中）間は渡さずに預かる
    await sleep(1500);
    assert.equal(r.standIn.delivery.pendingCount("lb"), 1, "選択の表示中は預かったまま");
    assert.equal(r.state("lb")?.activity, "needs-input", "選択は決まらない（計画の選択が残る）");
    await refused(r.resession.requestSleep("lb", ack));
    assert.ok(!r.stdin().includes("\r"), "選択を決める Enter が端末に書かれていない");
    // 利用者が答えた（計画の実行）
    queueDirect(dir, r.supervisor.status("lb").conversationId!, "Implement the plan.");
    await until(() => r.state("lb")?.activity === "idle", "答えた後は待機中", 15_000);
    await until(() => r.standIn.delivery.pendingCount("lb") === 0, "待機中になってから知らせが渡る", 20_000);
    await until(() => r.state("lb")?.activity === "idle", "知らせの turn が終わる", 20_000);
    const req = await r.resession.requestSleep("lb", ack);
    assert.equal(req.pending, true);
  } finally {
    await r.close();
  }
});

test("live-c. 待機中で入力欄に書きかけが在る時: 書きかけとつながらずに依頼の turn が始まり、眠る。眠った後に勝手に起きない", { skip: "E2-3 で消す（端末の道）（信頼の画面・計画の選択・入力欄の書きかけ・端末の byte に依る）" }, async () => {
  const { dir, proj } = fresh("lc");
  const r = build(dir, "turn", undefined, { FAKE_CODEX_UNTIL: "4000", FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_TURN_MS: "5000" });
  try {
    await r.sessions.create({ name: "lc", path: proj, agent: "codex", permissionMode: "default" });
    await idleReady(r, "lc");
    r.core.userInput("lc", Buffer.from("draft"));
    await sleep(200);
    const req = await r.resession.requestSleep("lc", ack);
    assert.equal(req.pending, true);
    await until(() => r.supervisor.status("lc") !== undefined && r.state("lc")?.activity === "working", "依頼の turn が始まる", 15_000);
    assert.equal(r.stdin(), "draft", "依頼の文は端末へ書かれず、書きかけは触られていない");
    await sleep(500); // 依頼の文が会話の記録に出てから、agent が引継ぎを渡す（実際の agent と同じ順）
    await r.resession.request("lc", "HANDOFF-C 続きは Z から");
    await until(() => r.state("lc")?.sleeping === true, "眠る", 12_000).catch((e) => { console.log("DBG", r.state("lc")?.activity, r.logs.slice(-6).map((l) => l.slice(0, 160))); throw e; });
    await sleep(2500);
    assert.equal(r.state("lc")?.sleeping, true, "勝手に起きない");
    assert.equal(r.state("lc")?.state, "stopped");
  } finally {
    await r.close();
  }
});

test("live-d. 眠る途中に message が届く: 眠り終えた後に起きて、1 回だけ渡る", { skip: "E2-3 で消す（端末の道）（信頼の画面・計画の選択・入力欄の書きかけ・端末の byte に依る）" }, async () => {
  const { dir, proj } = fresh("ld");
  let send: (() => void) | undefined;
  let slept = false; // 眠った事（途中に届いた message で、すぐ起きるので、状態の確かめでは見逃す）
  const r = build(dir, "turn", undefined, { FAKE_CODEX_UNTIL: "4000", FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_TURN_MS: "5000" }, { beforeSleepChange: (sl) => (sl && (slept = true), sl && send?.()) });
  try {
    await r.sessions.create({ name: "ld", path: proj, agent: "codex", permissionMode: "default" });
    await idleReady(r, "ld");
    send = () => r.standIn.deliverAwake("ld", { from_name: "o-cap", text: "MID-SLEEP" });
    await r.resession.requestSleep("ld", ack);
    await until(() => r.supervisor.status("ld") !== undefined && r.state("ld")?.activity === "working", "依頼の turn", 15_000);
    await sleep(500);
    await r.resession.request("ld", "HANDOFF-D 続きは W から");
    await until(() => slept, "眠る", 12_000);
    process.env.FAKE_CODEX_SCENE = "turn";
    await until(() => r.state("ld")?.sleeping === false, "起きる", 20_000);
    // 渡る道は 2 つ（codex queue → 会話の記録 / 最初の turn の前は端末）。合わせて 1 回
    const total = () => r.rolloutCount("MID-SLEEP") + (r.stdin().split("MID-SLEEP").length - 1);
    await until(() => total() >= 1, "渡る", 20_000);
    await sleep(1500);
    assert.equal(total(), 1, "1 回だけ渡る");
  } finally {
    await r.close();
  }
});
