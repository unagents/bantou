import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoticeDelivery, type PendingRecord, type Probe } from "../src/notice-delivery.js";

// 1 度記録で確かめた知らせは、後の照合が何と答えても（読み手の作り直し・改名・center の起動し直し・記録が読めない）本文を入れ直さない
const S = "s";
type Later = boolean | undefined;

function rig(later: Later) {
  let now = 1_000_000;
  let answered = false;
  const sent: string[] = [];
  const saved = new Map<string, PendingRecord[]>();
  const probe: Probe = { running: true, state: "idle", conversationId: "c0", afterAbort: false, firstTurnStarted: true, launchedAt: 1 };
  const deps = {
    enqueue: async (_s: string, text: string) => (sent.push(text), { queued: true as const, delivered: Promise.resolve(false), recheck: async () => false }),
    probe: () => ({ ...probe }),
    // 1 回目だけ「在る」、以後は later（false = 照合が変わった・undefined = 記録が読めない）
    hasNotice: async () => {
      if (!answered && probe.state !== "working") return false;
      if (!answered) {
        answered = true;
        return true;
      }
      return later;
    },
    persist: (s: string, r: PendingRecord[]) => void saved.set(s, r),
    log: (l: string) => process.env.DBG && console.error(l),
    now: () => now,
    timerMs: 60_000_000,
  };
  const mk = () => createNoticeDelivery(deps as never);
  return { sent, saved, probe, mk, tick: (ms: number) => (now += ms) };
}

const body = (sent: string[]) => sent.filter((t) => t.includes("BODY")).length;

for (const later of [false, undefined] as Later[]) {
  test(`確かめた後に照合が ${String(later)} に変わっても、本文は 1 回（同じ center）`, async () => {
    const r = rig(later);
    const d = r.mk();
    d.submit(S, { from: "p", text: "BODY" });
    await d.settle(S);
    assert.equal(body(r.sent), 1);
    r.probe.state = "working"; // 知らせの turn が動く
    await d.settle(S); // ここで「在る」
    assert.equal(r.saved.get(S)?.[0]?.recorded, true, "確かめた印が file に残らない");
    r.probe.state = "idle";
    for (let i = 0; i < 6; i++) {
      r.tick(20_000);
      await d.poke(S);
      await d.settle(S);
    }
    assert.equal(body(r.sent), 1);
    assert.equal(d.pendingCount(S), 0);
  });

  test(`確かめた後に center が起動し直し、照合が ${String(later)} でも、本文は 1 回`, async () => {
    const r = rig(later);
    const d = r.mk();
    d.submit(S, { from: "p", text: "BODY" });
    await d.settle(S);
    r.probe.state = "working";
    await d.settle(S);
    const recs = r.saved.get(S) ?? [];
    d.forget(S);
    const d2 = r.mk();
    r.probe.state = "idle";
    d2.restore(S, recs);
    for (let i = 0; i < 6; i++) {
      r.tick(20_000);
      await d2.poke(S);
      await d2.settle(S);
    }
    assert.equal(body(r.sent), 1);
  });
}

test("確かめた後に改名され、照合が false に変わっても、本文は 1 回", async () => {
  const r = rig(false);
  const d = r.mk();
  d.submit(S, { from: "p", text: "BODY" });
  await d.settle(S);
  r.probe.state = "working";
  await d.settle(S);
  d.rename(S, "t");
  r.probe.state = "idle";
  for (let i = 0; i < 6; i++) {
    r.tick(20_000);
    await d.poke("t");
    await d.settle("t");
  }
  assert.equal(body(r.sent), 1);
  assert.equal(d.pendingCount("t"), 0);
});
