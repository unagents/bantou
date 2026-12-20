import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJaiUsageProbe, normalizeJaiUsage, type JaiUsageReport } from "../../src/plugins/jai/context-usage.ts";

const single = (n: unknown) => ({ context: { single: true, inputTokens: n }, total: { inputTokens: 999999 }, estimatedSentTokens: 888888 });
const tick = () => new Promise((r) => setTimeout(r, 15));
const rig = (timeoutMs = 50) => {
  const out: JaiUsageReport[] = [];
  return { out, probe: createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs }) };
};

describe("normalizeJaiUsage", () => {
  it("single:true と有限の非負整数だけが値。窓・％ は null", () => {
    assert.deepEqual(normalizeJaiUsage(single(12440)), { usedTokens: 12440, windowTokens: null, percent: null });
    assert.deepEqual(normalizeJaiUsage(single(0)), { usedTokens: 0, windowTokens: null, percent: null });
  });
  it("null・single:false・不正値・欠けは測れない", () => {
    for (const bad of [null, undefined, "x", {}, { context: null }, { context: { single: false, inputTokens: 5 } }, { context: { inputTokens: 5 } }, { context: { single: "true", inputTokens: 5 } }, single(-1), single(1.5), single(NaN), single(Infinity), single("5"), single(undefined), { context: { single: true } }])
      assert.equal(normalizeJaiUsage(bad), null, JSON.stringify(bad));
  });
  it("累計・推定だけでは測れない（キャッシュも足さない）", () => {
    assert.equal(normalizeJaiUsage({ total: { inputTokens: 100 }, estimatedSentTokens: 50 }), null);
    assert.equal(normalizeJaiUsage({ context: { single: false, inputTokens: 7 }, total: { inputTokens: 100 } }), null);
    assert.equal(normalizeJaiUsage({ context: { single: true, inputTokens: 10, cacheReadTokens: 90, outputTokens: 5 } })?.usedTokens, 10);
  });
});

describe("JAI usage probe", () => {
  it("single:true → 値の知らせ（context event ではない）", async () => {
    const { out, probe } = rig();
    probe.onRunEnd("r1", { getUsage: async () => single(12440) });
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 12440 }]);
  });
  it("null / single:false / 不正値 → 測れない", async () => {
    for (const raw of [null, { context: { single: false, inputTokens: 3 } }, single(-4)]) {
      const { out, probe } = rig();
      probe.onRunEnd("r", { getUsage: async () => raw });
      await tick();
      assert.equal(out.length, 1);
      assert.deepEqual(out[0], { measured: false });
    }
  });
  it("累計や推定だけ → 測れない", async () => {
    const { out, probe } = rig();
    probe.onRunEnd("r", { getUsage: async () => ({ total: { inputTokens: 9 }, estimatedSentTokens: 9 }) });
    await tick();
    assert.deepEqual(out[0], { measured: false });
  });
  it("例外・同期の例外・時間切れ・getUsage 無し・query 無し: 呼びは即戻り、測れないになるだけ", async () => {
    const cases: Array<unknown> = [
      { getUsage: async () => { throw new Error("x"); } },
      { getUsage: () => { throw new Error("sync"); } },
      { getUsage: () => new Promise(() => {}) },
      {},
      null,
    ];
    for (const q of cases) {
      const { out, probe } = rig(20);
      const t0 = Date.now();
      probe.onRunEnd("r", q as never);
      assert.ok(Date.now() - t0 < 10, "run の終端を待たせない");
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(out.length, 1);
      assert.deepEqual(out[0], { measured: false });
    }
  });
  it("1 run に 1 回まで", async () => {
    const { out, probe } = rig();
    let calls = 0;
    const q = { getUsage: async () => (calls++, single(1)) };
    probe.onRunEnd("r1", q);
    probe.onRunEnd("r1", q);
    await tick();
    assert.equal(calls, 1);
    assert.equal(out.length, 1);
  });
  it("世代が進んだ後に来た遅い答えは捨てる", async () => {
    const { out, probe } = rig(500);
    let release!: (v: unknown) => void;
    probe.onRunEnd("r1", { getUsage: () => new Promise((r) => (release = r)) });
    probe.advance(); // モデルの変更・再開・停止
    release(single(77));
    await tick();
    assert.equal(out.length, 0);
    probe.onRunEnd("r2", { getUsage: async () => single(5) });
    await tick();
    assert.equal((out[0] as { usedTokens: number }).usedTokens, 5);
  });
  it("時間切れの後に来た答えは反映しない", async () => {
    const { out, probe } = rig(10);
    probe.onRunEnd("r", { getUsage: () => new Promise((r) => setTimeout(() => r(single(9)), 40)) });
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], { measured: false });
  });
  it("2 つの session が混ざらない", async () => {
    const a = rig();
    const b = rig();
    a.probe.onRunEnd("r", { getUsage: async () => single(1) });
    b.probe.onRunEnd("r", { getUsage: async () => single(2) });
    b.probe.advance();
    await tick();
    assert.equal((a.out[0] as { usedTokens: number }).usedTokens, 1);
    assert.equal(b.out.length, 0);
  });
  it("取得の答えの getter が投げても unhandled rejection にならず、測れない 1 回", async () => {
    const un: unknown[] = [];
    const h = (e: unknown) => un.push(e);
    process.on("unhandledRejection", h);
    try {
      const { out, probe } = rig();
      const raw = { get context(): never { throw new Error("getter"); } };
      probe.onRunEnd("r", { getUsage: async () => raw });
      await new Promise((r) => setTimeout(r, 60));
      assert.deepEqual(out, [{ measured: false }]);
      assert.equal(normalizeJaiUsage(raw), null);
      assert.equal(normalizeJaiUsage({ context: { single: true, get inputTokens(): number { throw new Error("g2"); } } }), null);
      assert.deepEqual(un, []);
    } finally {
      process.off("unhandledRejection", h);
    }
  });
  it("時間切れの後に reject が来ても、測れないは 1 回だけ", async () => {
    const { out, probe } = rig(10);
    probe.onRunEnd("r", { getUsage: () => new Promise((_, rej) => setTimeout(() => rej(new Error("late")), 30)) });
    await new Promise((r) => setTimeout(r, 70));
    assert.deepEqual(out, [{ measured: false }]);
  });
  it("知らせに run のモデルと経過が載る。モデルが前と違えば自分で世代を進める（advance を呼ばなくても）", async () => {
    let t = 1000;
    const out: JaiUsageReport[] = [];
    const probe = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs: 500, now: () => t });
    probe.onRunEnd("r1", { getUsage: async () => single(10) }, { model: "m1", startedAtMs: 900 });
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 10, runModel: "m1", runAgeMs: 100 }]);
    let release!: (v: unknown) => void;
    probe.onRunEnd("r2", { getUsage: () => new Promise((r) => (release = r)) }, { model: "m1", startedAtMs: 1000 });
    probe.onRunEnd("r3", { getUsage: async () => single(30) }, { model: "m2", startedAtMs: 1000 }); // モデルが変わった = 世代が進む
    release(single(777));
    await tick();
    assert.equal(out.length, 2);
    assert.equal((out[1] as { usedTokens: number }).usedTokens, 30);
  });
});
