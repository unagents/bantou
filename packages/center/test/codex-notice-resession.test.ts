/**
 * 通しの test: codex の会話へ queue で渡した知らせが記録に出た後、center が記録を読む前に、本物のリセッションの操作（sessions.restartFresh）で
 * 偽の codex を新しい会話に起こし直す。配線は daemon.ts と同じ（onStopping → 配送の setStopping、pastDelivered → supervisor.pastNotice。停止の時刻は remote-control の stop() も控える）。
 * a. 知らせの turn が停止で切れた → 新しい会話に [resend] で 1 回だけ入る
 * b. 知らせの turn が終わっていた → 新しい会話に入らない
 */
import { cleanEnv } from "./helpers/center-env.js";
import { ensureWrapperBinary } from "./helpers/wrapper-binary.js";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager } from "../src/sessions.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createStartupInput } from "../src/startup-input.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { createNoticeStore } from "../src/notice-store.js";
import { RESEND_MARK } from "../src/notice-delivery.js";
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

void cleanEnv;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`until: タイムアウト（${what}）`);
    await sleep(20);
  }
}
const work = mkdtempSync(join(testTmp(), "tmp-resession-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
const fake = join(work, "fake-codex.mjs");
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fake);
chmodSync(fake, 0o755);
const wrapperPath = ensureWrapperBinary();
mkdirSync(join(work, "bin"));
symlinkSync(fake, join(work, "bin", "codex"));
process.env.PATH = `${join(work, "bin")}:${process.env.PATH}`;

const READ_MS = 60_000; // 読む間隔（起き直す前には来ない）
const CHECK_MS = 4_000; // 確かめの間隔（止める前には来ない）
const IDLE_RESEND_MS = 400; // 待機中が続いた時の送り直し（既定 15 秒を短く）

/** daemon.ts と同じ組み方（codex の部品だけ偽の実行 file）。同じ state dir で作り直すと center の再起動になる。 */
function build(dir: string) {
  const home = join(dir, "home");
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const gate = join(dir, "gate"); // 在れば知らせの turn が終わる
  Object.assign(process.env, { CODEX_HOME: home, FAKE_CODEX_SCENE: "turn", FAKE_CODEX_UNTIL: "4000", FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json"), FAKE_CODEX_STDIN_LOG: join(dir, "stdin.hex") });
  delete process.env.FAKE_CODEX_FRESH_ID; // 最初の起動は場面の会話の id。リセッションの前に立てる（新しい会話は別の id）
  writeFileSync(join(home, "fake-queue-turn.json"), JSON.stringify({ FAKE_CODEX_QUEUE_TURN: "1", FAKE_CODEX_QUEUE_USER_MS: "100", FAKE_CODEX_QUEUE_GATE: gate }));
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);
  const cfg = parseConfig({ conversationView: false, remoteControl: { restartDelayMs: 50, maxRestarts: 3, stopGraceMs: 400 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const inputLock = createInputLock({ log, onUnlocked: (n, r) => startupInput.onUnlocked(n, r) });
  const startupInput = createStartupInput({ lock: inputLock, log });
  const core = createCore({ inputLocked: inputLock.isLocked });
  const hub = createAgentEventHub();
  const tracker = createSessionActivityTracker();
  const supervisor = createRemoteControlSupervisor({
    config: cfg,
    log,
    adapters: { codex: createCodexAdapter({ intervalMs: READ_MS, log }) },
    executables: { codex: { path: fake, source: "test" } },
    wrapper: { core, tokens: createSessionTokens(), path: wrapperPath, mcpUrl: () => null },
    inputLock,
    systemInstructions: { build: () => "SYS-1", labels: () => [] },
    onAgentEvents: (n, es) => hub.publish(n, es),
    onPromptOutcome: (n, o) => startupInput.finish(n, o),
  });
  const sessions = createSessionManager({
    config: cfg,
    supervisor,
    store: createJsonListStore(join(stateDir, "sessions.json"), log),
    agentStore: createJsonListStore(join(stateDir, "agent-sessions.json"), log),
    log,
    waitMs: 0,
    onSleepChange: () => {},
    onStopping: (n, v) => standIn.delivery.setStopping(n, v),
    onRenamed: (from, to) => standIn.onRenamed(from, to),
    startup: startupInput,
    inputLocked: inputLock.isLocked,
    activity: (n, startedAt, running) => tracker.get(n, startedAt, running),
  } as never);
  const infoOf = (n: string) => sessions.list().find((x) => x.name === n);
  const standIn = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: (n) => infoOf(n)?.capabilities?.messenger === "stand-in",
    isSleeping: (n) => infoOf(n)?.sleeping === true,
    stateOf: (n) => infoOf(n)?.activity ?? "unknown",
    enqueue: (n, text, state, o) => supervisor.enqueueNotice(n, text, state, o),
    probe: (n) => supervisor.noticeProbe(n),
    startupPending: (n) => startupInput.pending(n),
    store: createNoticeStore(join(stateDir, "pending-notices"), log),
    sessionNames: () => sessions.list().map((s) => s.name),
    alreadyDelivered: (n, text, conv, since, sentAt) => supervisor.hasNotice(n, text, conv, since, sentAt),
    countDelivered: (n, text, conv) => supervisor.beginNotice(n, text, conv),
    pastDelivered: (n, text, conv, sentAt, stoppedAt) => supervisor.pastNotice(n, text, conv, sentAt, stoppedAt),
    timing: { timerMs: CHECK_MS, idleResendMs: IDLE_RESEND_MS },
    log,
  });
  hub.subscribe((n, es) => {
    const s = sessions.list().find((x) => x.name === n);
    if (s) tracker.applyEvents(n, es, s.startedAt);
    standIn.onActivity(n);
    for (const ev of es) if (ev.type === "conversation") void sessions.noteConversation(n, ev.conversationId);
  });
  return {
    sessions,
    supervisor,
    standIn,
    logs,
    state: (n: string) => sessions.list().find((x) => x.name === n),
    /** 会話の記録（偽の codex の home の rollout）に、本文が書かれた回数 */
    rolloutCount: (text: string): number => {
      const walk = (d: string): string[] => {
        if (!existsSync(d)) return [];
        return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      };
      return walk(join(home, "sessions")).reduce((k, f) => k + readFileSync(f, "utf8").split(text).length - 1, 0);
    },
    close: () => supervisor.shutdown(),
  };
}

const fresh = (n: string) => {
  const dir = mkdtempSync(join(work, `${n}-`));
  const proj = join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  return { dir, proj };
};
/** 読む間隔が長いので、起動を待つ間だけ test から記録を読ませる（beginNotice は記録を読み直す） */
const SCENE_ID = "019b7ca9-91ad-7001-8000-000010000000";
/** 記録の file の名前に在る会話の id（新しい会話の id を探す）。 */
const convIds = (dir: string): string[] => {
  const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [e.name])) : []);
  return walk(join(dir, "home", "sessions")).flatMap((f) => /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(f)?.[1] ?? []);
};
let readDir = "";
const read = (r: ReturnType<typeof build>, n: string): void => {
  for (const id of convIds(readDir)) void r.supervisor.beginNotice(n, "-", id).catch(() => {});
};
const idleReady = async (r: ReturnType<typeof build>, n: string, not?: string) => {
  await until(() => (read(r, n), r.supervisor.status(n).conversationId !== undefined && r.supervisor.status(n).conversationId !== not), "会話の id が分かる", 30_000);
  await until(() => (read(r, n), r.state(n)?.state === "connected" && r.state(n)?.activity === "idle"), "待機中", 30_000);
};

for (const how of ["cut", "done"] as const) {
  test(`codex の知らせ: queue で渡し、記録に出た後・読む前にリセッション（${how === "cut" ? "turn が停止で切れた → [resend] で 1 回" : "turn が終わっていた → 入れない"}）`, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
    const { dir, proj } = fresh(how);
    const r = build(dir);
    readDir = dir;
    const name = "rs";
    try {
      await r.sessions.create({ name, path: proj, agent: "codex", permissionMode: "default" });
      await idleReady(r, name);
      const oldConv = r.supervisor.status(name).conversationId!;
      const TEXT = `RESESSION-${how}-NOTICE`;
      if (how === "done") writeFileSync(join(dir, "gate"), "");
      r.standIn.deliverAwake(name, { from_name: "o-cap", text: TEXT } as never);
      await until(() => r.rolloutCount(TEXT) === 1, "記録に出る", 10_000);
      if (how === "done") await until(() => r.rolloutCount('"task_complete"') >= 2, "知らせの turn が終わる", 10_000);
      process.env.FAKE_CODEX_FRESH_ID = "1";
      await r.sessions.restartFresh(name);
      await idleReady(r, name, oldConv);
      const end = Date.now() + 10_000;
      while (Date.now() < end && r.standIn.delivery.hasUnits(name)) await sleep(100);
      await sleep(1_500);
      const why = `\n${r.logs.filter((l) => l.includes("知らせ") || l.includes("渡") || l.includes("会話")).join("\n")}`;
      assert.equal(r.rolloutCount(RESEND_MARK.trim()), how === "cut" ? 1 : 0, `新しい会話に [resend] で入れた回数${why}`);
      assert.equal(r.rolloutCount(TEXT), how === "cut" ? 2 : 1, `全部の記録での回数${why}`);
      assert.equal(r.standIn.delivery.hasUnits(name), false, "預かりは空");
    } finally {
      await r.close();
    }
  });
}
