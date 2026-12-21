import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoticeResult } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";

const flush = () => new Promise((r) => setTimeout(r, 15));

/** 会話の道の session（claude・codex・jai 共通）: 端末の child が無く、発言（send）で渡す。 */
function rig(opts: { wakeOnHeld: boolean }) {
  const v = { sleeping: false, running: true };
  const sent: string[] = [];
  const woke: string[] = [];
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => v.sleeping,
    stateOf: () => "idle" as SessionActivity,
    enqueue: async (_n, text): Promise<NoticeResult> => {
      if (!v.running || v.sleeping) return { queued: false, reason: "not-running" };
      sent.push(text);
      return { queued: true };
    },
    probe: () => ({ running: v.running, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }),
    alreadyDelivered: async () => true,
    wake: async (n) => {
      woke.push(n);
      v.sleeping = false;
      await bridge.onSleepChange(n, false);
    },
    wakeOnHeld: () => opts.wakeOnHeld,
    log: () => {},
  });
  return { v, sent, woke, bridge };
}

test("会話の道: 眠る時に預かりが残っても、起こし直さず眠ったまま。起きた時に 1 回だけ渡す", async () => {
  const r = rig({ wakeOnHeld: false });
  r.v.running = false; // 渡せない間に届いた
  r.bridge.deliverAwake("s1", { from_name: "o", text: "hello" });
  await flush();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  r.v.sleeping = true;
  await r.bridge.onSleepChange("s1", true);
  await flush();
  assert.deepEqual(r.woke, [], "眠りを預かりで取り消さない");
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1, "預かりは失わない");
  r.v.sleeping = false;
  r.v.running = true;
  await r.bridge.onSleepChange("s1", false);
  await flush();
  assert.deepEqual(r.sent, ["[messenger message from o]\nhello"]);
  await r.bridge.onSleepChange("s1", false);
  await flush();
  assert.equal(r.sent.length, 1, "2 回目は渡さない");
});

test("会話の道: 起きている間は預かりが発言として渡る", async () => {
  const r = rig({ wakeOnHeld: false });
  r.bridge.deliverAwake("s1", { from_name: "o", text: "hi" });
  await flush();
  assert.deepEqual(r.sent, ["[messenger message from o]\nhi"]);
});

test("端末の道（既定）: 従来どおり眠った後に預かりが残れば起こす", async () => {
  const r = rig({ wakeOnHeld: true });
  r.v.running = false;
  r.bridge.deliverAwake("s1", { from_name: "o", text: "x" });
  await flush();
  r.v.sleeping = true;
  await r.bridge.onSleepChange("s1", true);
  await flush();
  assert.deepEqual(r.woke, ["s1"]);
});
