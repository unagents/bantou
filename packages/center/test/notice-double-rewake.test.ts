/**
 * 起き直しを 2 回またぐ時（停止 → 起こす → 確かめる前にまた停止 → 起こす）と、リセッションの直後に center が終わる時
 * （停止の時刻を控えた後・新しい会話の id が決まる前・[resend] を入れた直後）。知らせは消えず、同じ会話に 2 回入らない。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import { createNoticeDelivery, RECORD_LAG_MS, RESEND_MARK, type PastNoticeVerdict, type Probe } from "../src/notice-delivery.js";
import { testTmp } from "./helpers/test-tmp.js";

const TEXT = "[messenger message from o-cap]\nR";

function center(dir: string, clock: { ms: number }, probe: Probe, rows: { conv: string; text: string; at: number }[], past: PastNoticeVerdict) {
  const store = createNoticeStore(dir, () => {});
  const asks: { conv: string; sentAt: number; stoppedAt?: number }[] = [];
  const d = createNoticeDelivery({
    enqueue: async (_s, text, o) => {
      // 入れた物はその会話の記録に出る。c1（最初の会話）へ入れた物は、停止で記録に出ないまま切れる
      if (probe.conversationId !== "c1") rows.push({ conv: probe.conversationId ?? "?", text, at: clock.ms });
      return { queued: true, route: o.route } as never;
    },
    probe: () => probe,
    hasNotice: async (_s, text, conv, _since, sentAt) => rows.some((r) => r.conv === (conv ?? probe.conversationId) && r.text === text && r.at >= (sentAt ?? 0)),
    pastNotice: async (_s, _t, conv, sentAt, stoppedAt) => (asks.push({ conv, sentAt, ...(stoppedAt !== undefined ? { stoppedAt } : {}) }), past),
    begin: async () => 0,
    persist: (n, r) => store.save(n, r),
    log: () => {},
    idleResendMs: 1000,
    now: () => clock.ms,
    timerMs: 2 ** 30,
  });
  for (const { session, records } of store.loadAll()) d.restore(session, records);
  const step = async (adv = 0): Promise<void> => {
    clock.ms += adv;
    await d.poke("s");
    await d.settle("s");
  };
  return { d, store, asks, step };
}

const probeOf = (conv: string | undefined): Probe => ({ running: true, state: "idle", ...(conv ? { conversationId: conv } : {}), afterAbort: false, firstTurnStarted: true, ready: true });
const count = (rows: { conv: string; text: string }[], conv: string) => rows.filter((r) => r.conv === conv && r.text.endsWith(TEXT)).length;

test("起き直しを 2 回またぐ: 前の会話（最初に渡した会話）と最初の停止の時刻で照合し、新しい会話に 1 回だけ入れる", async () => {
  for (const past of ["resend", "missing", "delivered"] as const) {
    const dir = mkdtempSync(join(testTmp(), "tmp-rewake2-"));
    try {
      const clock = { ms: 1_000_000 };
      const rows: { conv: string; text: string; at: number }[] = [];
      const probe = probeOf("c1");
      const c = center(dir, clock, probe, rows, past);
      c.d.submit("s", { from: "o", text: TEXT });
      await c.step();
      // queue で c1 に渡した（記録に出る前に止める）
      const t1 = clock.ms + 10;
      clock.ms = t1;
      c.d.setStopping("s", true);
      probe.running = false;
      await c.step(10);
      // 起こす（c2）。確かめる前にまた止める
      c.d.setStopping("s", false);
      Object.assign(probe, probeOf("c2"));
      c.d.setStopping("s", true);
      probe.running = false;
      await c.step(10);
      // 起こす（c3）
      c.d.setStopping("s", false);
      Object.assign(probe, probeOf("c3"));
      for (let i = 0; i < 4; i++) await c.step(RECORD_LAG_MS);
      assert.ok(c.asks.length >= 1, `${past}: 前の会話を見た ${JSON.stringify(c.d.snapshot("s"))} ${JSON.stringify(rows)}`);
      assert.deepEqual(c.asks.map((a) => [a.conv, a.stoppedAt]), c.asks.map(() => ["c1", t1]), `${past}: 最初に渡した会話と、最初の停止の時刻`);
      assert.equal(count(rows, "c3"), past === "delivered" ? 0 : 1, `${past}: c3 に入れた回数`);
      assert.equal(count(rows, "c2"), 0, `${past}: c2 には入れない`);
      assert.deepEqual(c.store.loadAll(), [], `${past}: 確かめた後は残らない`);
      c.d.forget("s");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("リセッションの直後に center が終わる（停止の時刻を控えた後・新しい会話の id が決まる前・[resend] を入れた直後）", async () => {
  for (const when of ["after-stop", "before-id", "after-resend"] as const) {
    const dir = mkdtempSync(join(testTmp(), "tmp-rewake2-"));
    try {
      const clock = { ms: 1_000_000 };
      const rows: { conv: string; text: string; at: number }[] = [];
      const probe = probeOf("c1");
      let c = center(dir, clock, probe, rows, "resend");
      c.d.submit("s", { from: "o", text: TEXT });
      await c.step();
      c.d.setStopping("s", true);
      probe.running = false;
      await c.step(10);
      if (when !== "after-stop") {
        c.d.setStopping("s", false);
        Object.assign(probe, probeOf(undefined)); // 新しい会話の id がまだ無い
        await c.step(RECORD_LAG_MS);
        if (when === "after-resend") {
          Object.assign(probe, probeOf("c2"));
          for (let i = 0; i < 2; i++) await c.step(RECORD_LAG_MS);
          assert.equal(count(rows, "c2"), 1, "[resend] を c2 に入れた");
          assert.ok(rows.some((r) => r.text.startsWith(RESEND_MARK)));
        }
      }
      // center が終わる（file だけが残る）。作り直して、c2 で起きる
      const left = c.d.snapshot("s");
      c.d.forget("s");
      c.store.save("s", left);
      Object.assign(probe, probeOf("c2"));
      c = center(dir, clock, probe, rows, "resend");
      for (let i = 0; i < 4; i++) await c.step(RECORD_LAG_MS);
      assert.equal(count(rows, "c2"), 1, `${when}: c2 に 1 回だけ`);
      assert.deepEqual(c.store.loadAll(), [], `${when}: 確かめた後は残らない`);
      c.d.forget("s");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
