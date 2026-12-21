import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionActivity } from "../src/session-activity.js";
import { createConversationNotice } from "../src/conversation-notice.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";

const flush = () => new Promise((r) => setTimeout(r, 25));

/** daemon.ts と同じ配線（createConversationNotice を stand-in bridge へ繋ぐ）。端末の noticeProbe は undefined を返す（会話の道には無い）。 */
function rig(o: { state: string; activity?: SessionActivity; record?: boolean; termProbe?: boolean }) {
  const v = { state: o.state, sleeping: false, activity: (o.activity ?? "unknown") as SessionActivity };
  const events: { kind: string; text: string; at: number }[] = [];
  const sent: string[] = [];
  const woke: string[] = [];
  const conv = createConversationNotice({
    isConversation: () => true,
    supervisorOf: () => ({ state: v.state, sessionId: "c1" }),
    send: async (_n, text) => {
      sent.push(text);
      if (o.record !== false) events.push({ kind: "user_message", text, at: Date.now() });
      return true;
    },
    eventsOf: () => events,
    hasNoticePath: () => false,
  });
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => v.sleeping,
    stateOf: (n) => conv.stateOf(n, v.activity),
    enqueue: async (n, text) => conv.enqueue(n, text),
    probe: (n) => (o.termProbe ? undefined : conv.probe(n)),
    wake: async (n) => { woke.push(n); },
    wakeOnHeld: (n) => conv.wakeOnHeld(n),
    alreadyDelivered: (n, t, c, s, at) => conv.alreadyDelivered(n, t, c, s, at),
    log: () => {},
  });
  return { v, events, sent, woke, bridge, conv };
}

test("配線: ready で activity が unknown のままでも、預かった知らせが発言で渡る（起動直後）", async () => {
  const r = rig({ state: "ready" });
  r.bridge.deliverAwake("s1", { from_name: "center", text: "hi" });
  await flush();
  assert.deepEqual(r.sent, ["[messenger message from center]\nhi"]);
});

test("配線: starting の間は渡さず預かり、ready になったら渡す", async () => {
  const r = rig({ state: "starting" });
  r.bridge.deliverAwake("s1", { from_name: "center", text: "hi" });
  await flush();
  assert.equal(r.sent.length, 0);
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  r.v.state = "ready";
  await r.bridge.onSleepChange("s1", false);
  await flush();
  assert.equal(r.sent.length, 1);
  await r.bridge.onSleepChange("s1", false);
  await flush();
  assert.equal(r.sent.length, 1, "2 回渡さない");
});

test("配線: probe を端末の noticeProbe（会話の道では undefined）に戻すと渡らない（この配線が渡す事の裏）", async () => {
  const r = rig({ state: "ready", termProbe: true });
  r.bridge.deliverAwake("s1", { from_name: "center", text: "hi" });
  await flush();
  assert.equal(r.sent.length, 0);
});

test("配線: 預かりが在っても眠りは取り消さず起こさない（wakeOnHeld）", () => {
  const r = rig({ state: "ready" });
  assert.equal(r.conv.wakeOnHeld("s1"), false);
});

test("alreadyDelivered: 会話の記録に発言が無ければ false（渡し直す）、在れば true", async () => {
  const r = rig({ state: "ready", record: false });
  const text = "[messenger message from center]\nhi";
  assert.equal(await r.conv.alreadyDelivered("s1", text), false);
  r.events.push({ kind: "user_message", text, at: 100 });
  assert.equal(await r.conv.alreadyDelivered("s1", text, undefined, undefined, 50), true);
  assert.equal(await r.conv.alreadyDelivered("s1", text, undefined, undefined, 500), false, "渡す前の同じ本文は数えない");
});

test("center が handed の後・発言の前に落ちた: 記録に無い handed は渡し直し、記録に在れば 2 回渡さない", async () => {
  // 記録に載らない send（落ちて届かなかった）を模す: 1 回目は記録に無い → 確かめで false
  const r = rig({ state: "ready", record: false });
  r.bridge.deliverAwake("s1", { from_name: "center", text: "x" });
  await flush();
  assert.equal(r.sent.length >= 1, true);
  const text = r.sent[0]!;
  assert.equal(await r.conv.alreadyDelivered("s1", text), false, "記録に無い物を渡った事にしない");
  const ok = rig({ state: "ready" });
  ok.bridge.deliverAwake("s1", { from_name: "center", text: "x" });
  await flush();
  await ok.bridge.onSleepChange("s1", false);
  await flush();
  assert.equal(ok.sent.length, 1);
});
