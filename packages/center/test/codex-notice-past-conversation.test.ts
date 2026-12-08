/**
 * 別の会話で起きた時（リセッション）: 前の会話に入れた知らせを、前の会話の記録とその turn の終わり方で扱う。
 * a. 停止の依頼の後に、列の知らせの行と turn_aborted が書かれた → 新しい会話に [resend] で 1 回だけ入れる。もう 1 度起き直しても増えない
 * b. 前の会話で知らせの turn が終わっていた → 入れない
 * c. 前の会話で利用者が中断していた（停止の依頼より前） → 入れない
 * d. 前の会話の記録 file が無い・読めない → 新しい会話に 1 回入れる
 * 配送は stand-in-bridge（daemon.ts と同じ配線: pastDelivered → 配送の pastNotice）を通し、照合は codex の signals の pastTurn で実際の file を読む。
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyPastNotice } from "../src/agents/codex/past-notice.js";
import { createCodexSignals } from "../src/agents/codex/signals.js";
import { RESEND_MARK, type PendingRecord } from "../src/notice-delivery.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-pastconv-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const OLD = "019b7ca9-91ad-7001-8000-0000200000a1";
const NEW = "019b7ca9-91ad-7001-8000-0000200000b2";
const TEXT = "[messenger message from o-cap]\nPAST-CONV-NOTICE";
const iso = (t: number): string => new Date(t).toISOString();
const line = (t: number, payload: object): string => JSON.stringify({ timestamp: iso(t), type: "event_msg", payload });
const userLine = (t: number, text: string): string => line(t, { type: "user_message", message: text });
const started = (t: number, id: string): string => line(t, { type: "task_started", turn_id: id });
const complete = (t: number, id: string): string => line(t, { type: "task_complete", turn_id: id, last_agent_message: "ok" });
const aborted = (t: number, id: string): string => line(t, { type: "turn_aborted", turn_id: id, reason: "interrupted" });

/** CODEX_HOME を作り、前の会話の記録を置く（lines = null なら置かない）。 */
function home(name: string, lines: string[] | null): string {
  const dir = join(work, name);
  const day = join(dir, "sessions", "2026", "01", "02");
  mkdirSync(day, { recursive: true });
  if (lines) {
    const meta = JSON.stringify({ timestamp: iso(1), type: "session_meta", payload: { id: OLD } });
    writeFileSync(join(day, `rollout-2026-01-02T03-04-05-${OLD}.jsonl`), [meta, ...lines].join("\n") + "\n");
  }
  return dir;
}

/** stand-in-bridge を daemon.ts と同じ形で組む。前の会話（OLD）に queue で渡した 1 件を戻し、新しい会話（NEW）で待機中にする。 */
async function scene(codexHome: string, sentAt: number, stoppedAt: number | undefined) {
  const signals = createCodexSignals({ host: { log: () => {} }, intervalMs: 60_000 });
  signals.source.start({ home: { dir: codexHome }, launchedAt: Date.now(), conversationId: NEW, onEvents: () => {} } as never);
  signals.source.stop(); // 起動の後の読みは要らない（前の会話の file を読む口だけ使う）
  const logs: string[] = [];
  const sent: string[] = [];
  let calls = 0;
  const pastDelivered = async (_n: string, text: string, conv: string, at: number, stopAt?: number) => {
    calls++;
    try {
      return classifyPastNotice(await signals.messages.pastTurn(conv, text, at), stopAt);
    } catch {
      return "unknown" as const;
    }
  };
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => "idle",
    enqueue: async (_n, text) => {
      sent.push(text);
      return { queued: true } as never;
    },
    probe: () => ({ running: true, conversationId: NEW, afterAbort: false, firstTurnStarted: true, ready: true }) as never,
    alreadyDelivered: async (_n, text, conv) => (conv === NEW ? sent.includes(text) : false),
    pastDelivered,
    timing: { timerMs: 0, idleResendMs: 60_000 },
    log: (m: string) => logs.push(m),
  } as never);
  const rec: PendingRecord = { text: TEXT, status: "handed", route: "queue", conversationId: OLD, at: sentAt, resends: 0, ...(stoppedAt !== undefined ? { stoppedAt } : {}) };
  bridge.delivery.restore("s", [rec]);
  for (let i = 0; i < 5; i++) await bridge.delivery.poke("s");
  return { bridge, sent, logs, calls: () => calls };
}

const T0 = Date.parse("2026-01-02T03:04:10.000Z");

test("a. 停止の依頼の後に知らせの行と turn_aborted → 新しい会話に [resend] で 1 回だけ。起き直しても増えない", async () => {
  const stopAt = T0 + 5_000;
  const h = home("a", [started(T0 - 1000, "u1"), userLine(T0 - 1000, "USER WORK"), complete(T0 + 4_000, "u1"), started(stopAt + 100, "n1"), userLine(stopAt + 100, TEXT), aborted(stopAt + 300, "n1")]);
  const r = await scene(h, T0, stopAt);
  assert.deepEqual(r.sent, [`${RESEND_MARK}${TEXT}`], r.logs.join("\n"));
  // 新しい会話の記録に出た（alreadyDelivered が真）→ 確かめて消える。もう 1 度起き直しても入れない
  for (let i = 0; i < 3; i++) await r.bridge.delivery.poke("s", { wake: true });
  assert.equal(r.sent.length, 1, r.logs.join("\n"));
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
});

test("a'. 終わりの行が無い（center が落ちて停止の時刻が無い）→ 新しい会話に [resend] で 1 回", async () => {
  const h = home("a2", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT)]);
  const r = await scene(h, T0, undefined);
  assert.deepEqual(r.sent, [`${RESEND_MARK}${TEXT}`]);
});

test("b. 前の会話で知らせの turn が終わっていた → 新しい会話に入れない", async () => {
  const h = home("b", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), complete(T0 + 900, "n1")]);
  const r = await scene(h, T0, T0 + 5_000);
  assert.deepEqual(r.sent, []);
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
  assert.ok(r.calls() >= 1, "前の会話を照合した（配線で落ちない）");
});

test("c. 前の会話で利用者が中断していた（停止の依頼より十分前）→ 新しい会話に入れない", async () => {
  const h = home("c", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), aborted(T0 + 900, "n1")]);
  const r = await scene(h, T0, T0 + 30_000);
  assert.deepEqual(r.sent, []);
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
});

test("c'. 中断と停止の依頼が近くて分けられない → 失わない側（1 回入れる）", async () => {
  const h = home("c2", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), aborted(T0 + 900, "n1")]);
  const r = await scene(h, T0, T0 + 1_500);
  assert.deepEqual(r.sent, [`${RESEND_MARK}${TEXT}`]);
});

test("d. 前の会話の記録 file が無い → 新しい会話に 1 回入る", async () => {
  const r = await scene(home("d", null), T0, T0 + 5_000);
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0]!.endsWith(TEXT));
});

test("d'. 前の会話の記録 file が読めない → 確かめられないと log に出し、新しい会話に 1 回入る", { skip: process.getuid?.() === 0 }, async () => {
  const h = home("d2", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), complete(T0 + 900, "n1")]);
  const f = join(h, "sessions", "2026", "01", "02", `rollout-2026-01-02T03-04-05-${OLD}.jsonl`);
  chmodSync(f, 0o000);
  try {
    const r = await scene(h, T0, T0 + 5_000);
    assert.equal(r.sent.length, 1);
    assert.equal(r.logs.filter((l) => l.startsWith("前の会話の記録を確かめられない")).length, 1, r.logs.join("\n"));
  } finally {
    chmodSync(f, 0o644);
  }
});
