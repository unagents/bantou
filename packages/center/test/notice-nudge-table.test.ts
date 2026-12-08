/**
 * 中断の後の 1 行（NUDGE_TEXT）を送る条件の組み合わせ。どの組み合わせでも「2 回続けて貼る」「止まったまま渡らない」が無い。
 * - 1 回目の Enter が効かない（待機中・中断の後のまま）時、次は貼らずに Enter だけを送る。
 * - 上限まで送った後は送らない。止めて起き直したら、また貼って試す（知らせは捨てない）。
 * - turn が始まった後の nudge は、また貼る。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoticeDelivery, MAX_RESENDS, NUDGE_TEXT, type Probe } from "../src/notice-delivery.js";

const N = "[messenger message from o-cap]\n";

function harness(init: Partial<Probe> = {}) {
  const clock = { ms: 1_000_000 };
  const probe: Probe = { running: true, state: "idle", conversationId: "c1", afterAbort: true, firstTurnStarted: true, ready: true, ...init };
  const sent: { text: string; route: string; enterOnly: boolean }[] = [];
  let refuse: string | null = null;
  const d = createNoticeDelivery({
    enqueue: async (_s, text, o) => {
      if (refuse) return { queued: false, reason: refuse };
      sent.push({ text, route: o.route, enterOnly: !!o.enterOnly });
      return { queued: true, delivered: Promise.resolve(false), recheck: () => Promise.resolve(false) };
    },
    probe: () => probe,
    hasNotice: async () => false,
    begin: async () => 0,
    log: () => {},
    idleResendMs: 1000,
    now: () => clock.ms,
    timerMs: 2 ** 30,
  });
  // queue に入れた（handed）知らせ 1 件
  d.restore("s", [{ text: `${N}Q`, status: "handed", route: "queue", conversationId: "c1", at: clock.ms - 60_000, resends: 0, since: 0 }]);
  const step = async (advance = 0): Promise<void> => {
    clock.ms += advance;
    await d.poke("s");
    await d.settle("s");
  };
  const nudges = () => sent.filter((x) => x.text === NUDGE_TEXT);
  return { d, probe, sent, clock, step, nudges, refuse: (r: string | null) => void (refuse = r) };
}

test("中断の後・1 回目: すぐ貼る。Enter が効かず待機中が続く: 待機中が idleResendMs 続いた時に Enter だけ。上限で止まる", async () => {
  const h = harness();
  await h.step();
  assert.deepEqual(h.nudges().map((x) => x.enterOnly), [false], "1 回目は貼る");
  await h.step(500);
  assert.equal(h.nudges().length, 1, "待機中が短い間は送らない（続けて貼らない）");
  for (let i = 0; i < MAX_RESENDS + 3; i++) {
    await h.step(10); // idleSince を置く
    await h.step(1100);
  }
  const ns = h.nudges();
  assert.equal(ns.length, MAX_RESENDS, "上限まで");
  assert.deepEqual(ns.slice(1).map((x) => x.enterOnly), ns.slice(1).map(() => true), "2 回目からは貼らない");
  assert.equal(h.sent.filter((x) => x.text.includes("Q")).length, 0, "中断の後、本文は入れ直さない");
  assert.equal(h.d.snapshot("s").length, 1, "知らせは捨てない");
  h.d.forget("s");
});

test("上限の後: 止めて起き直すと、また貼って試す", async () => {
  const h = harness();
  for (let i = 0; i < MAX_RESENDS + 2; i++) {
    await h.step(10);
    await h.step(1100);
  }
  assert.equal(h.nudges().length, MAX_RESENDS);
  h.d.setStopping("s", true);
  h.probe.running = false;
  await h.step(10);
  h.d.setStopping("s", false);
  h.probe.running = true;
  await h.step(10);
  await h.step(1100);
  const ns = h.nudges();
  assert.equal(ns.length, MAX_RESENDS + 1, "起き直した後に 1 回");
  assert.equal(ns[ns.length - 1].enterOnly, false, "新しい入力欄には貼る");
  assert.equal(h.d.snapshot("s").length, 1);
  h.d.forget("s");
});

test("nudge の後に turn が始まり、また中断した: 次の nudge は貼る（Enter だけにしない）", async () => {
  const h = harness();
  await h.step();
  h.probe.state = "working";
  h.probe.afterAbort = false;
  await h.step(10);
  h.probe.state = "idle";
  h.probe.afterAbort = true;
  await h.step(10);
  await h.step(1100);
  assert.deepEqual(h.nudges().map((x) => x.enterOnly), [false, false]);
  h.d.forget("s");
});

test("書きかけが在る間（user-draft で断られる）は数えず、無くなったら貼る", async () => {
  const h = harness();
  h.refuse("user-draft");
  await h.step();
  await h.step(1100);
  assert.equal(h.nudges().length, 0);
  h.refuse(null);
  await h.step(10);
  assert.deepEqual(h.nudges().map((x) => x.enterOnly), [false], "断られた物は数えず、貼る");
  h.d.forget("s");
});

test("中断の後でない: 待機中が idleResendMs 続いた時に 1 回だけ貼り、その後も出なければ預かりに戻して 1 回入れ直す", async () => {
  const h = harness({ afterAbort: false });
  await h.step();
  assert.equal(h.nudges().length, 0, "すぐには送らない");
  await h.step(1100);
  assert.deepEqual(h.nudges().map((x) => x.enterOnly), [false]);
  await h.step(10);
  await h.step(1100);
  await h.step(10);
  assert.equal(h.nudges().length, 1, "2 回目は無い");
  assert.equal(h.sent.filter((x) => x.text.includes("Q")).length, 1, "入れ直しは 1 回");
  h.d.forget("s");
});
