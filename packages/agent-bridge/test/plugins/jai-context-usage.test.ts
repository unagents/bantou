import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createJaiUsageProbe, normalizeJaiUsage, type JaiRunInfo, type JaiUsageReport } from "../../src/plugins/jai/context-usage.ts";

const single = (n: unknown) => ({ context: { single: true, inputTokens: n }, total: { inputTokens: 999999 }, estimatedSentTokens: 888888 });
const tick = () => new Promise((r) => setTimeout(r, 15));
const RUN: JaiRunInfo = { model: null, startedAtMs: 1000 };
const NONE = { runModel: null, runAgeMs: 0 };
const rig = (timeoutMs = 50) => {
  const out: JaiUsageReport[] = [];
  const p = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs, now: () => 1000 });
  // 既定の run の情報（model: null = 既定のままの session）を足す
  const probe = { ...p, onRunEnd: (id: string, q: Parameters<typeof p.onRunEnd>[1], run: JaiRunInfo = RUN) => p.onRunEnd(id, q, run) };
  return { out, probe };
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
    assert.deepEqual(out, [{ measured: true, usedTokens: 12440, ...NONE }]);
  });
  it("null / single:false / 不正値 → 測れない", async () => {
    for (const raw of [null, { context: { single: false, inputTokens: 3 } }, single(-4)]) {
      const { out, probe } = rig();
      probe.onRunEnd("r", { getUsage: async () => raw });
      await tick();
      assert.equal(out.length, 1);
      assert.deepEqual(out[0], { measured: false, ...NONE });
    }
  });
  it("累計や推定だけ → 測れない", async () => {
    const { out, probe } = rig();
    probe.onRunEnd("r", { getUsage: async () => ({ total: { inputTokens: 9 }, estimatedSentTokens: 9 }) });
    await tick();
    assert.deepEqual(out[0], { measured: false, ...NONE });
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
      assert.deepEqual(out[0], { measured: false, ...NONE });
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
    assert.deepEqual(out[0], { measured: false, ...NONE });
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
      assert.deepEqual(out, [{ measured: false, ...NONE }]);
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
    assert.deepEqual(out, [{ measured: false, ...NONE }]);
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

describe("遅れて届く前の run の答え（同じモデル・世代のまま）", () => {
  const probeAt = (timeoutMs = 500) => {
    const out: JaiUsageReport[] = [];
    const probe = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs, now: () => 1000 });
    return { out, probe };
  };
  const later = () => { let release!: (v: unknown) => void; const q = { getUsage: () => new Promise((r) => (release = r)) }; return { q, release: (v: unknown) => release(v) }; };

  it("後の run が先に答えた後に届いた前の run の値は捨てる（後の run の値を上書きしない）", async () => {
    const { out, probe } = probeAt();
    const r1 = later();
    probe.onRunEnd("r1", r1.q, { model: "m1", startedAtMs: 900 });
    probe.onRunEnd("r2", { getUsage: async () => single(20) }, { model: "m1", startedAtMs: 1000 });
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 20, runModel: "m1", runAgeMs: 0 }]);
    r1.release(single(77)); // 前の run の遅い答え
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 20, runModel: "m1", runAgeMs: 0 }]);
  });
  it("後の run が終わった後なら、前の run の答えが後の run の答えより先に届いても捨てる", async () => {
    const { out, probe } = probeAt();
    const r1 = later(), r2 = later();
    probe.onRunEnd("r1", r1.q, { model: null, startedAtMs: 900 });
    probe.onRunEnd("r2", r2.q, { model: null, startedAtMs: 950 });
    r1.release(single(10));
    await tick();
    assert.deepEqual(out, []);
    r2.release(single(30));
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 30, runModel: null, runAgeMs: 50 }]);
  });
  it("後の run が測れない（時間切れ）でも、前の run の遅い値・前の run の時間切れで戻さない", async () => {
    const { out, probe } = probeAt(20);
    const r1 = later();
    probe.onRunEnd("r1", r1.q, { model: "m1", startedAtMs: 900 });
    probe.onRunEnd("r2", { getUsage: () => new Promise(() => {}) }, { model: "m1", startedAtMs: 1000 });
    await new Promise((r) => setTimeout(r, 60)); // 両方の時間切れ
    assert.deepEqual(out, [{ measured: false, runModel: "m1", runAgeMs: 0 }]);
    r1.release(single(77));
    await tick();
    assert.deepEqual(out, [{ measured: false, runModel: "m1", runAgeMs: 0 }]);
  });
  it("後の run が始まる前（前の run の答えが先）なら、前の run の値も後の run の値も順に出る", async () => {
    const { out, probe } = probeAt();
    const r1 = later();
    probe.onRunEnd("r1", r1.q, { model: "m1", startedAtMs: 900 });
    r1.release(single(10));
    await tick();
    probe.onRunEnd("r2", { getUsage: async () => single(20) }, { model: "m1", startedAtMs: 1000 });
    await tick();
    assert.deepEqual(out.map((r) => (r as { usedTokens: number }).usedTokens), [10, 20]);
  });
});

describe("run の情報は必須（欠け・不正は「測れない」）と runModel の意味", () => {
  it("既定のままの session（model: null）の run は runModel: null で値が出る（実行子の実モデル名ではない）", async () => {
    const { out, probe } = rig();
    probe.onRunEnd("r", { getUsage: async () => single(5) }, { model: null, startedAtMs: 1000 });
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 5, runModel: null, runAgeMs: 0 }]);
  });
  it("startedAtMs が NaN・Infinity・未来・数でない、run が無い → 値があっても測れない（1 回）", async () => {
    for (const run of [{ model: "m", startedAtMs: NaN }, { model: "m", startedAtMs: Infinity }, { model: "m", startedAtMs: 5000 }, { model: "m", startedAtMs: "1" }, { model: "m" }, undefined, { model: 3, startedAtMs: 1000 }]) {
      const out: JaiUsageReport[] = [];
      const probe = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs: 50, now: () => 1000 });
      probe.onRunEnd("r", { getUsage: async () => single(9) }, run as never);
      await tick();
      assert.equal(out.length, 1, JSON.stringify(run));
      assert.equal(out[0]?.measured, false, JSON.stringify(run));
      // 不正な欄は載せない（置き物の値は、host が「別の run の物」と見て捨て、前の値が残る）。正しい欄は載せる
      const okModel = typeof run?.model === "string", okStart = run?.startedAtMs === 1000;
      assert.deepEqual(out[0], { measured: false, ...(okModel ? { runModel: run?.model } : {}), ...(okStart ? { runAgeMs: 0 } : {}) }, JSON.stringify(run));
    }
  });
  it("不正な run の情報では、覚えているモデルも世代も動かない（前の正しい run の答えを捨てない）", async () => {
    const out: JaiUsageReport[] = [];
    const probe = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs: 500, now: () => 1000 });
    let release!: (v: unknown) => void;
    probe.onRunEnd("r1", { getUsage: () => new Promise((r) => (release = r)) }, { model: "m1", startedAtMs: 900 });
    probe.onRunEnd("r2", { getUsage: async () => single(9) }, { model: "m2", startedAtMs: NaN });
    probe.onRunEnd("r3", { getUsage: async () => single(9) }, undefined as never);
    release(single(10));
    await tick();
    assert.deepEqual(out.filter((r) => r.measured), [{ measured: true, usedTokens: 10, runModel: "m1", runAgeMs: 100 }]);
  });
  it("経過は、取得を待った分を含む（モデルを A→B→A と戻す間に来た旧い A の答えを、host が見分けられる）", async () => {
    let t = 1000;
    const out: JaiUsageReport[] = [];
    const probe = createJaiUsageProbe({ emit: (e) => out.push(e), timeoutMs: 500, now: () => t });
    let release!: (v: unknown) => void;
    probe.onRunEnd("r1", { getUsage: () => new Promise((r) => (release = r)) }, { model: "A", startedAtMs: 900 });
    t = 3000;
    release(single(10));
    await tick();
    assert.deepEqual(out, [{ measured: true, usedTokens: 10, runModel: "A", runAgeMs: 2100 }]);
  });
});
