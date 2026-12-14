/**
 * 通しの test: codex の会話へ queue で渡した知らせの turn の途中（終わる前）に改名する。
 * 同じ会話で起き、本文は記録に 1 回、続きを促す 1 行は 1 回（端末の道で渡り、記録に出る）。
 * 停止の時に turn_aborted の行が書かれる場合と、書かれない場合の 2 つ。
 * 偽の codex は、続きの起動で場面の turn を流し直さず（FAKE_CODEX_NO_REPLAY）、端末の入力を記録に書く（FAKE_CODEX_STDIN_RECORD）。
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
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

void cleanEnv;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** 出来事を待つ。時間の上限は持たない（CPU を取り合うと遅れるだけなので、上限は test 全体の timeout だけにする）。落ちた時に何を待っていたかを残す。 */
let waitingFor = "";
async function until(fn: () => boolean, what: string): Promise<void> {
  waitingFor = what;
  while (!fn()) await sleep(20);
  waitingFor = "";
}
const TEST_TIMEOUT_MS = 180_000;
const work = mkdtempSync(join(testTmp(), "tmp-relaunch-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
const fake = join(work, "fake-codex.mjs");
copyFileSync(fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url)), fake);
chmodSync(fake, 0o755);
const wrapperPath = ensureWrapperBinary();
const SCENE_ID = "019b7ca9-91ad-7001-8000-000010000000";
mkdirSync(join(work, "bin"));
symlinkSync(fake, join(work, "bin", "codex"));
process.env.PATH = `${join(work, "bin")}:${process.env.PATH}`;

const READ_MS = 60_000; // 読む間隔（起き直す前には来ない）
const CHECK_MS = 4_000; // 確かめの間隔（止める前には来ない）
const IDLE_RESEND_MS = 400; // 待機中が続いた時の送り直し（既定 15 秒を短く）

/** daemon.ts と同じ組み方（codex の部品だけ偽の実行 file）。同じ state dir で作り直すと center の再起動になる。 */
function build(dir: string, abortOnExit: boolean) {
  const home = join(dir, "home");
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const gate = join(dir, "never"); // 作らない: 知らせの turn は終わらない
  Object.assign(process.env, { CODEX_HOME: home, FAKE_CODEX_SCENE: "turn", FAKE_CODEX_UNTIL: "4000", FAKE_CODEX_SCENES_DIR: fileURLToPath(new URL("./fixtures/codex/scenes/", import.meta.url)), FAKE_CODEX_RECORD: join(dir, "rec.json"), FAKE_CODEX_STDIN_LOG: join(dir, "stdin.hex"), FAKE_CODEX_NO_REPLAY: "1", FAKE_CODEX_STDIN_RECORD: "1" });
  if (abortOnExit) process.env.FAKE_CODEX_ABORT_ON_EXIT = "1";
  else delete process.env.FAKE_CODEX_ABORT_ON_EXIT;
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
    // 失敗の時に照合の答えを残す（本文は出さない）
    alreadyDelivered: async (n, text, conv, since, sentAt) => {
      const a = await supervisor.hasNotice(n, text, conv, since, sentAt);
      log(`[test] 照合 session=${n} conv=${conv ?? "-"} since=${since ?? "-"} sentAt=${sentAt ?? "-"} → ${String(a)} t=${Date.now()}`);
      return a;
    },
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
    /** 記録の全部の行の種類（本文は出さない） */
    kinds: (): string => {
      const walk = (d: string): string[] => {
        if (!existsSync(d)) return [];
        return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      };
      return walk(join(home, "sessions")).flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { const j = JSON.parse(l) as { type?: string; payload?: { type?: string } }; return `${j.type}/${j.payload?.type}`; } catch { return "?"; } })).join(" ");
    },
    /** 失敗の時に残す: 本文を含む記録の行の種類と時刻（本文は出さない） */
    rows: (text: string): string => {
      const walk = (d: string): string[] => {
        if (!existsSync(d)) return [];
        return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      };
      return walk(join(home, "sessions"))
        .flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => l.includes(text)).map((l) => { try { const j = JSON.parse(l) as { timestamp?: string; type?: string; payload?: { type?: string } }; return `${j.timestamp} ${j.type}/${j.payload?.type}`; } catch { return "?"; } }))
        .join("\n");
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
const read = (r: ReturnType<typeof build>, n: string): void => void r.supervisor.beginNotice(n, "-", SCENE_ID).catch(() => {});
const idleReady = async (r: ReturnType<typeof build>, n: string) => {
  await until(() => (read(r, n), r.supervisor.status(n).conversationId === SCENE_ID), "会話の id が分かる");
  await until(() => (read(r, n), r.state(n)?.state === "connected" && r.state(n)?.activity === "idle"), "待機中");
};
const CONTINUE = "[bantou] 直前の知らせの処理が、session の停止で途中で切れた。";

for (const aborted of [true, false]) {
  test(`codex の知らせ: 知らせの turn の途中で改名（turn_aborted の行が${aborted ? "在る" : "無い"}）→ 同じ会話で起き、促す 1 行が 1 回、本文は 1 回`, { timeout: TEST_TIMEOUT_MS }, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async (t) => {
    t.after(() => { if (waitingFor) process.stderr.write(`待っていた出来事: ${waitingFor}\n`); });
    const { dir, proj } = fresh(aborted ? "ab" : "noab");
    const r = build(dir, aborted);
    let name = "rl";
    const dump = () => `${r.logs.filter((l) => l.includes("知らせ") || l.includes("渡") || l.includes("促") || l.includes("[test]")).join("\n")}\n--- 記録の行 ${r.kinds()}\n--- 状態 ${JSON.stringify(r.standIn.delivery.snapshot(name).map((u) => ({ status: u.status, route: u.route, cont: u.cont, resends: u.resends })))}`;
    try {
      await r.sessions.create({ name, path: proj, agent: "codex", permissionMode: "default" });
      await idleReady(r, name);
      const TEXT = `RELAUNCH-${aborted ? "ab" : "noab"}-NOTICE`;
      r.standIn.deliverAwake(name, { from_name: "o-cap", text: TEXT } as never);
      await until(() => r.standIn.delivery.snapshot(name).some((u) => u.status === "handed"), "渡した");
      await until(() => r.rolloutCount(TEXT) >= 1, "記録に書いた");
      // 知らせの turn は終わらない（合図の file を作らない）。その途中で改名する
      await r.sessions.update({ name, newName: "rl2" } as never);
      name = "rl2";
      await until(() => (read(r, name), r.supervisor.status(name).conversationId === SCENE_ID), "同じ会話で起きる");
      await until(() => r.rolloutCount(CONTINUE) >= 1, "促す 1 行が記録に出る");
      await until(() => !r.standIn.delivery.hasUnits(name), "知らせが片付く");
      // 送り直しの規則を何度も過ぎる時間、増えない事を見る
      await sleep(3_000);
      assert.equal(r.rolloutCount(CONTINUE), 1, `促す 1 行は 1 回\n${dump()}`);
      assert.equal(r.rolloutCount(TEXT), 1, `本文は 1 回\n${dump()}`);
      assert.equal(r.supervisor.status(name).conversationId, SCENE_ID, "同じ会話");
      assert.equal(r.kinds().includes("event_msg/turn_aborted"), aborted, `turn_aborted の行の有無\n${r.kinds()}`);
    } finally {
      await r.close();
    }
  });
}
