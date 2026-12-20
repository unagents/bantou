/** Codex の発言が相手を待つ間の、落ち・中断・答えの無い相手。どの発言も、届くのは 1 回か、理由つきの断り。 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardHandle } from "@agent-hand/bantou-agent-bridge/runtime";
import { openRun, settle, watch } from "./helpers/manual-app-server.ts";

describe("次の発言が前の返事を待つ間に app-server が落ちる", () => {
  /** 追加の発言 m1 に答えないまま turn が終わり、next・next2 が m1 の返事を待っている所 */
  async function waiting(o: Parameters<typeof openRun>[0] = {}) {
    const t = await openRun(o);
    const p = await t.working();
    const m1 = watch(t.h.send({ text: "m1" })); await settle();
    p.completed("tu-0"); await settle();
    const next = watch(t.h.send({ text: "next" })); const next2 = watch(t.h.send({ text: "next2" })); await settle();
    assert.deepEqual([m1.r, next.r, next2.r, p.names()], ["渡した", "待ち", "待ち", ["start:zero", "steer:m1"]]);
    return { t, p, next, next2 };
  }

  it("起こし直しが済んでから、頼んだ順に 1 回ずつ届く。届いたか分からない発言は送り直さない", async () => {
    const { t, p, next, next2 } = await waiting();
    p.crash(); await settle();
    const q = t.p;
    assert.notEqual(q, p);
    assert.deepEqual(q.names(), ["start:next"]);
    q.call("start:next").ok({ turn: { id: "tu-1" } }); q.started("tu-1"); await settle();
    assert.equal(q.call("steer:next2").params.expectedTurnId, "tu-1");
    assert.deepEqual([next.r, next2.r, q.names()], ["渡した", "渡した", ["start:next", "steer:next2"]]);
    await t.h.close();
  });

  it("起こし直しの間は待ち、失敗したら、どちらも理由つきで断る", async () => {
    const { t, p, next, next2 } = await waiting({ prepare: (n) => (n === 2 ? "error" : "ok") });
    p.crash(); await settle();
    for (const x of [next, next2]) assert.match(x.r, /codex が止まったので/);
    assert.equal(t.seen.at(-1)?.kind, "run_end");
  });

  it("起こし直しの間に中断したら、待っていた発言は送らない。後の発言は送る", async () => {
    const { t, p, next, next2 } = await waiting({ prepare: (n) => (n === 2 ? "hold" : "ok") });
    p.crash(); await settle();
    assert.deepEqual([next.r, next2.r], ["待ち", "待ち"]);
    await assert.rejects(t.h.interrupt(), { code: "not_running" }); await settle();
    for (const x of [next, next2]) assert.match(x.r, /中断したので/);
    const after = watch(t.h.send({ text: "after" }));
    for (let i = 0; i < 3; i++) { t.f.release(); await settle(); }
    assert.deepEqual([after.r, t.p.names()], ["渡した", ["start:after"]]);
    await t.h.close();
  });

  it("turn/start の答えを待つ間でも同じ。答えの無い turn/start は送り直さない", async () => {
    const t = await openRun();
    const a = watch(t.h.send({ text: "a" })); const b = watch(t.h.send({ text: "b" })); await settle();
    t.p.crash(); await settle();
    assert.deepEqual([a.r, b.r, t.p.names()], ["渡した", "渡した", ["start:b"]]);
    await t.h.close();
  });

  it("はっきり断られて送り直しを待つ発言も、起こし直しの後に、頼んだ順に 1 回だけ届く", async () => {
    const t = await openRun();
    const p = await t.working();
    void t.h.send({ text: "m1" }); const m2 = watch(t.h.send({ text: "m2" })); await settle();
    p.completed("tu-0"); p.call("steer:m2").refuse(); await settle(); // m1 の返事を待つので、まだ送り直さない
    const next = watch(t.h.send({ text: "next" })); await settle();
    p.crash(); await settle();
    const q = t.p;
    assert.deepEqual(q.names(), ["start:m2"]);
    q.call("start:m2").ok({ turn: { id: "tu-1" } }); await settle();
    assert.deepEqual([m2.started, next.r, q.names()], ["始まった", "渡した", ["start:m2", "steer:next"]]);
    await t.h.close();
  });
});

describe("「失敗」と返した発言は、後から送らない", () => {
  it("答えも知らせも来ない turn/start が 2 回続く: 3 つ目は、包みの上限（60 秒）より前に理由つきで断り、後から届かない", async (c) => {
    c.mock.timers.enable({ apis: ["setTimeout"] });
    const t = await openRun();
    const h = guardHandle(t.h, new AbortController().signal); // Center と同じ包みを通す
    const tick = async (ms: number) => { for (let i = 0; i < ms; i += 1000) { c.mock.timers.tick(1000); await settle(4); } };
    const [a, b, d] = ["a", "b", "c"].map((text) => watch(h.send({ text }))); await settle();
    const p = t.p;
    assert.deepEqual([a!.r, b!.r, d!.r, p.names()], ["渡した", "待ち", "待ち", ["start:a"]]);
    await tick(30_000); p.call("start:a").timeout(); await settle();
    assert.deepEqual([b!.r, d!.r, p.names()], ["渡した", "待ち", ["start:a", "start:b"]]);
    await tick(29_000);
    assert.match(d!.r, /前の発言に答えないので/);
    await tick(1000); p.call("start:b").timeout(); await settle(); await tick(5_000);
    assert.deepEqual(p.names(), ["start:a", "start:b"], "失敗と返した発言は届かない");
    const again = watch(h.send({ text: "c" })); await settle();
    assert.deepEqual([again.r, p.names()], ["渡した", ["start:a", "start:b", "start:c"]], "利用者が送り直した分が 1 回だけ届く");
    await h.close();
  });

  it("上限は、頼んだ時から数える（起こし直しを待つ間も含む）。短い sendTimeoutMs にも従う", async (c) => {
    c.mock.timers.enable({ apis: ["setTimeout"] });
    const t = await openRun({ prepare: (n) => (n === 2 ? "hold" : "ok") }, { request: { sendTimeoutMs: 1000 } });
    const h = guardHandle(t.h, new AbortController().signal, { sendTimeoutMs: 1000 });
    const a = watch(h.send({ text: "a" })); const b = watch(h.send({ text: "b" })); await settle();
    c.mock.timers.tick(500); t.p.crash(); await settle();
    assert.deepEqual([a.r, b.r], ["渡した", "待ち"]);
    c.mock.timers.tick(499); await settle();
    assert.match(b.r, /起動が終わらないので/);
    for (let i = 0; i < 3; i++) { t.f.release(); await settle(); }
    c.mock.timers.tick(1000); await settle();
    assert.deepEqual(t.p.names(), []);
    await h.close();
  });
});
