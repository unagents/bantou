/**
 * 同じ会話で起き直した時、知らせの行は記録に在るが、その turn が center の停止で切れていた: 本文は入れ直さず、続きを促す 1 行を 1 回だけ送る。
 * turn が終わっていた・利用者が中断した時は送らない。停止 = 改名・center の終了・SIGKILL（停止の時刻が残らない）。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import { createNoticeDelivery, RECORD_LAG_MS, type Probe } from "../src/notice-delivery.js";
import { classifyPastNotice, type PastNoticeTurn } from "../src/agents/codex/past-notice.js";
import { testTmp } from "./helpers/test-tmp.js";

const TEXT = "[messenger message from o-cap]\nR";
const CONTINUE_TEXT = "[bantou] 直前の知らせの処理が、session の停止で途中で切れた。まだ終わっていなければ、続きをする。";
type End = "open" | "stop-abort" | "complete" | "user-abort";

function center(dir: string, clock: { ms: number }, probe: Probe, rows: { conv: string; text: string; at: number }[], end: { v: End; stopAt: number }) {
  const store = createNoticeStore(dir, () => {});
  const d = createNoticeDelivery({
    enqueue: async (_s, text) => {
      rows.push({ conv: probe.conversationId ?? "?", text, at: clock.ms });
      probe.state = "working"; // 記録に出て turn が始まる
      return { queued: true, delivered: Promise.resolve(true), recheck: () => Promise.resolve(true) };
    },
    probe: () => probe,
    hasNotice: async (_s, text, conv, _since, sentAt) => rows.some((r) => r.conv === (conv ?? probe.conversationId) && r.text === text && r.at >= (sentAt ?? 0)),
    pastNotice: async (_s, _t, _conv, _sentAt, stoppedAt) => {
      const e = end.v;
      const turn: PastNoticeTurn = e === "open" ? { found: true, end: "open", endAt: null } : e === "complete" ? { found: true, end: "complete", endAt: end.stopAt - 60_000 } : { found: true, end: "aborted", endAt: e === "stop-abort" ? end.stopAt : end.stopAt - 60_000 };
      return classifyPastNotice(turn, stoppedAt);
    },
    begin: async () => 0,
    persist: (n, r) => store.save(n, r),
    log: () => {},
    idleResendMs: 1000,
    now: () => clock.ms,
    timerMs: 2 ** 30,
  });
  for (const { session, records } of store.loadAll()) d.restore(session, records);
  return d;
}

const probeOf = (): Probe => ({ running: true, state: "idle", conversationId: "c1", afterAbort: false, firstTurnStarted: true, ready: true });

for (const how of ["rename", "exit", "sigkill"] as const) {
  for (const e of ["open", "stop-abort", "complete", "user-abort"] as const) {
    // SIGKILL では停止の時刻が残らないので、中断の行は利用者の中断と区別できない（送らない側）。終わりの行が無い時だけ送る
    const want = e === "open" || (e === "stop-abort" && how !== "sigkill") ? 1 : 0;
    test(`記録に出た直後の停止（${how}）・turn の終わり=${e} → 同じ会話で起こす: 本文 1 回、促す 1 行は ${want} 回`, async () => {
      const dir = mkdtempSync(join(testTmp(), "tmp-cont-"));
      try {
        const clock = { ms: 1_000_000 };
        const rows: { conv: string; text: string; at: number }[] = [];
        const probe = probeOf();
        const end = { v: e as End, stopAt: 0 };
        let d = center(dir, clock, probe, rows, end);
        let name = "s";
        d.submit(name, { from: "o", text: TEXT });
        await d.settle(name);
        assert.equal(rows.length, 1);
        // 記録に出た 6 ms 後に止める
        clock.ms += 6;
        end.stopAt = clock.ms;
        probe.running = false;
        if (how === "rename") {
          d.setStopping(name, true);
          d.rename(name, "s2");
          name = "s2";
          d.setStopping(name, false);
        } else if (how === "exit") {
          d.setStopping(name, true);
          d = center(dir, clock, probe, rows, end);
        } else {
          // SIGKILL: 停止の時刻を控えないまま center が落ちた
          d = center(dir, clock, probe, rows, end);
        }
        // 同じ会話で起こす
        Object.assign(probe, probeOf(), { state: "idle" });
        for (let i = 0; i < 5; i++) {
          clock.ms += RECORD_LAG_MS;
          probe.state = "idle"; // 促す 1 行の turn は、この模型ではすぐ終わる
          await d.poke(name, { wake: i === 0 });
          await d.settle(name);
        }
        const body = rows.filter((r) => r.text.endsWith(TEXT)).length;
        const cont = rows.filter((r) => r.text === CONTINUE_TEXT).length;
        assert.equal(body, 1, "本文は入れ直さない");
        assert.equal(cont, want, JSON.stringify(d.snapshot(name)));
        assert.deepEqual(d.snapshot(name), [], "確かめた後は残らない");
        d.forget(name);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

test("複数の知らせが同じ turn で切れた: 促す 1 行は 1 回", async () => {
  const dir = mkdtempSync(join(testTmp(), "tmp-cont-"));
  try {
    const clock = { ms: 1_000_000 };
    const rows: { conv: string; text: string; at: number }[] = [];
    const probe = probeOf();
    const end = { v: "open" as End, stopAt: 0 };
    const d = center(dir, clock, probe, rows, end);
    d.submit("s", { from: "o", text: TEXT });
    d.submit("s", { from: "p", text: TEXT + "2" });
    await d.settle("s");
    probe.state = "idle"; // 2 件目も同じ turn に入った（束ねて渡す）
    await d.settle("s");
    probe.state = "working";
    clock.ms += 6;
    d.setStopping("s", true);
    probe.running = false;
    await d.settle("s");
    d.setStopping("s", false);
    Object.assign(probe, probeOf());
    for (let i = 0; i < 5; i++) {
      clock.ms += RECORD_LAG_MS;
      probe.state = "idle";
      await d.poke("s", { wake: i === 0 });
    }
    assert.equal(rows.filter((r) => r.text === CONTINUE_TEXT).length, 1);
    d.forget("s");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
