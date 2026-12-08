import assert from "node:assert/strict";
import { test } from "node:test";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession, SendPlan } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { createNoticeDelivery, MAX_RECHECKS } from "../src/notice-delivery.js";

const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };

function rig(o: { state: SessionActivity; firstTurnStarted?: boolean; afterAbort?: boolean; confirm?: boolean; refresh?: () => Promise<void> }) {
  const v = { state: o.state };
  const written: string[] = [];
  const queued: string[] = [];
  const calls = { refresh: 0 };
  const session: NoticeSession = {
    running: true,
    state: () => v.state,
    firstTurnStarted: o.firstTurnStarted ?? true,
    afterAbort: o.afterAbort ?? false,
    write: async (p: SendPlan) => void written.push(...p.steps.map((s) => s.bytes.toString())),
    refresh: async () => {
      calls.refresh++;
      await o.refresh?.();
    },
  };
  const notice = createCodexEnqueueNotice({
    runQueue: async (args) => (queued.push(args[args.length - 1]), { code: 0 }),
    confirm: async (i) => (o.confirm ?? true) && i.timeoutMs > 0,
    log: () => {},
    timeoutMs: 20,
  });
  return { v, written, queued, calls, run: (conversationId: string | undefined) => notice({ conversationId, text: "hi", home, session }) };
}

test("送る直前に状態を読み直す: 読み直しで許可待ちになったら端末に 1 byte も書かない（端末経路）", async () => {
  for (const o of [{ firstTurnStarted: false }, { afterAbort: true }]) {
    const r = rig({ state: "idle", ...o, refresh: async () => void (r.v.state = "needs-input") });
    const res = await r.run("c1");
    assert.equal(r.calls.refresh, 1);
    assert.equal(r.written.length, 0);
    assert.equal(res.queued, o.afterAbort === true, "中断の後は queue（端末に書かない）、最初の turn の前は入れない");
  }
});

test("状態不明: queue 経路でも端末に書かない（queue は端末に触れない）", async () => {
  const r = rig({ state: "unknown" });
  const res = await r.run("c1");
  assert.equal(r.written.length, 0);
  assert.ok(res.queued);
});

test("中断の後の待機中: 端末へ送り、記録で届いた事を確かめる。出なければ false（recheck も false）", async () => {
  const ok = rig({ state: "idle", afterAbort: true });
  const a = await ok.run("c1");
  assert.ok(a.queued);
  assert.equal(ok.written.length, 2);
  assert.equal(await a.delivered, true);
  const ng = rig({ state: "idle", afterAbort: true, confirm: false });
  const b = await ng.run("c1");
  assert.ok(b.queued);
  assert.equal(await b.delivered, false);
  assert.equal(await b.recheck(), false);
});

test("会話の id が分からない時（最初の turn の前）: 端末に送っても届いた事は確かめられない（delivered=false）", async () => {
  const r = rig({ state: "idle", firstTurnStarted: false });
  const res = await r.run(undefined);
  assert.ok(res.queued);
  assert.equal(await res.delivered, false);
});

test("delivery: 状態不明で入れられない間は預かり（端末に書かない）、待機中で入る", async () => {
  const r = rig({ state: "unknown", firstTurnStarted: false });
  const d = createNoticeDelivery({ enqueue: () => r.run(), log: () => {} });
  d.submit("s", { from: "a-cap", text: "x" });
  await new Promise((s) => setTimeout(s, 30));
  assert.equal(r.written.length, 0);
  assert.equal(d.pendingCount("s"), 1);
  r.v.state = "idle";
  await d.poke("s");
  assert.equal(r.written.length, 2);
  assert.equal(d.pendingCount("s"), 0);
});

// 仕様: 届かない時は知らせ直す。実装は MAX_RECHECKS 回確かめて諦め、入れ直さない（知らせは失われる）。
test("delivery: 届かない物は、確かめ続けた後に知らせ直す（仕様）", { todo: "実装は入れ直さず log だけで諦める" }, async () => {
  let enq = 0;
  const d = createNoticeDelivery({ enqueue: async () => (enq++, { queued: true, delivered: Promise.resolve(false), recheck: async () => false }), log: () => {} });
  d.submit("s", { from: "a", text: "x" });
  await new Promise((s) => setTimeout(s, 10));
  for (let i = 0; i <= MAX_RECHECKS + 1; i++) await d.poke("s");
  assert.ok(enq >= 2, `enqueue は ${enq} 回`);
});
