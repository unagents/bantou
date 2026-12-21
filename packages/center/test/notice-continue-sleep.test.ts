/**
 * 知らせの turn の中でエージェントが眠る・リセッションする（center の停止は、エージェント自身の依頼）:
 * - 眠った直後に、続きを促す 1 行のために起こさない
 * - 別の会話で起きた時、その会話に続きを促す 1 行を入れない（本文も入れない）
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTINUE_TEXT } from "../src/notice-delivery.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";

const TEXT = "[messenger message from o-cap]\nSLEEP-IN-TURN";

function scene() {
  const probe = { running: true, state: "idle", conversationId: "c1", afterAbort: false, firstTurnStarted: true, ready: true } as Record<string, unknown>;
  const rows: { conv: string; text: string }[] = [];
  const sent: string[] = [];
  const wakes: string[] = [];
  const logs: string[] = [];
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => probe.state,
    enqueue: async (_n: string, text: string) => {
      sent.push(text);
      rows.push({ conv: probe.conversationId as string, text });
      probe.state = "working";
      return { queued: true };
    },
    probe: () => probe,
    alreadyDelivered: async (_n: string, text: string, conv?: string) => rows.some((r) => r.text === text && r.conv === (conv ?? probe.conversationId)),
    // 停止で turn が切れた（turn_aborted が停止の時刻に在る）
    pastDelivered: async () => "resend" as const,
    wake: async (n: string) => void wakes.push(n),
    timing: { timerMs: 0, idleResendMs: 60_000 },
    log: (m: string) => logs.push(m),
  } as never);
  return { bridge, probe, sent, wakes, logs };
}

test("知らせの turn の中で眠る → 眠った直後に起こさない", async () => {
  const r = scene();
  r.bridge.delivery.submit("s", { from: "o-cap", text: TEXT });
  for (let i = 0; i < 3; i++) await r.bridge.delivery.poke("s");
  assert.equal(r.sent.length, 1);
  // エージェントが眠る道具を呼ぶ → center が止める
  r.bridge.delivery.setStopping("s", true);
  r.probe.running = false;
  r.probe.state = "idle";
  await r.bridge.onSleepChange("s", true);
  await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(r.wakes, [], r.logs.join("\n"));
});

test("知らせの turn の中でリセッション → 新しい会話に続きを促す 1 行も本文も入らない", async () => {
  const r = scene();
  r.bridge.delivery.submit("s", { from: "o-cap", text: TEXT });
  for (let i = 0; i < 3; i++) await r.bridge.delivery.poke("s");
  assert.equal(r.sent.length, 1);
  r.bridge.delivery.setStopping("s", true);
  r.probe.running = false;
  await r.bridge.delivery.poke("s");
  // 新しい会話で起きる
  Object.assign(r.probe, { running: true, state: "idle", conversationId: "c2" });
  r.bridge.delivery.setStopping("s", false);
  for (let i = 0; i < 4; i++) await r.bridge.delivery.poke("s", { wake: true });
  assert.equal(r.sent.filter((t) => t === CONTINUE_TEXT).length, 0, r.logs.join("\n"));
  assert.equal(r.sent.filter((t) => t.includes("SLEEP-IN-TURN")).length, 1);
});

test("知らせの turn の途中で許可待ちになり、そこで改名 → 同じ会話で起きると、続きを促す 1 行が 1 回", async () => {
  const r = scene();
  r.bridge.delivery.submit("s", { from: "o-cap", text: TEXT });
  for (let i = 0; i < 2; i++) await r.bridge.delivery.poke("s");
  r.probe.state = "needs-input";
  for (let i = 0; i < 2; i++) await r.bridge.delivery.poke("s");
  r.bridge.delivery.setStopping("s", true);
  r.probe.running = false;
  await r.bridge.delivery.poke("s");
  Object.assign(r.probe, { running: true, state: "idle" });
  r.bridge.delivery.setStopping("s", false);
  for (let i = 0; i < 4; i++) await r.bridge.delivery.poke("s", { wake: true });
  assert.equal(r.sent.filter((t) => t === CONTINUE_TEXT).length, 1, r.logs.join("\n"));
  assert.equal(r.sent.filter((t) => t.includes("SLEEP-IN-TURN")).length, 1);
});

test("利用者が止めた session（眠りではない）に知らせが届いても、眠りの起こし直し（wake）は起きない", async () => {
  const r = scene();
  r.bridge.delivery.submit("s", { from: "o-cap", text: TEXT });
  for (let i = 0; i < 3; i++) await r.bridge.delivery.poke("s");
  assert.equal(r.sent.length, 1);
  // 画面の「止める」= sessions.stop: markStopping(true) と process の停止。sleep の通知（onSleepChange(true)）は来ない
  r.bridge.delivery.setStopping("s", true);
  r.probe.running = false;
  r.probe.state = "idle";
  r.bridge.deliverAwake("s", { id: 1, from_name: "o-cap", text: "[messenger message from o-cap]\nAFTER-STOP" } as never);
  for (let i = 0; i < 4; i++) await r.bridge.delivery.poke("s");
  await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(r.wakes, [], r.logs.join("\n"));
  assert.equal(r.sent.filter((t) => t.includes("AFTER-STOP")).length, 0);
});
