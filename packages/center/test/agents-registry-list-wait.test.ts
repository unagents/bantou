// AP8-S4f（D90）: 一覧は毎回、確かめの答えを待つ。時間切れは控えに書かない。上限を過ぎた確かめには合流しない。時計は偽。
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { agentDescriptors, listAgents, probeAgents, probeAgentsFresh, invalidateProbes, resetProbesForTest, settleProbesForList, setProbeForTest, PROBE_TIMEOUT_MS } from "../src/agents/registry.js";

const codex = () => agentDescriptors().find((d) => d.id === "codex")!;
const state = () => { const c = listAgents().find((a) => a.id === "codex")!; return [c.available, c.reason] as const; };
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r)); };
type P = ReturnType<NonNullable<ReturnType<typeof codex>["probe"]>>;

async function withProbe(fn: (set: (f: () => P) => void) => Promise<void>, timeoutMs?: number): Promise<void> {
  const d = codex(); const orig = d.probe;
  const rejections: unknown[] = []; const onRej = (e: unknown) => rejections.push(e);
  process.on("unhandledRejection", onRej);
  try {
    resetProbesForTest(timeoutMs);
    await fn((f) => { d.probe = f; });
    await flush();
    assert.deepEqual(rejections, []);
  } finally { process.off("unhandledRejection", onRej); d.probe = orig; resetProbesForTest(); mock.timers.reset(); }
}

test("使えない → 入れる → 1 回目の一覧で「使える」", () => withProbe(async (set) => {
  set(async () => ({ ok: false, reason: "codex が無い" }));
  await settleProbesForList();
  assert.deepEqual(state(), [false, "codex が無い"]);
  set(async () => { await flush(); return { ok: true, path: "/x/codex", source: "PATH" }; });
  await settleProbesForList();
  assert.deepEqual(state(), [true, null]);
}));

test("使える → 消す → 1 回目の一覧で「使えない + 理由」", () => withProbe(async (set) => {
  set(async () => ({ ok: true, path: "/x/codex", source: "PATH" }));
  await settleProbesForList();
  assert.equal(state()[0], true);
  set(async () => { await flush(); return { ok: false, reason: "消えた" }; });
  await settleProbesForList();
  assert.deepEqual(state(), [false, "消えた"]);
}));

test("返らない確かめの後に直る。時間切れは控えに書かず（前の答えが残る）、合流しない", () => withProbe(async (set) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  setProbeForTest("codex", { ok: false, reason: "前の答え" });
  let calls = 0; const hang: Array<() => void> = [];
  set(() => { calls++; return new Promise<never>((_r, rej) => { hang.push(() => rej(new Error("やっと失敗"))); }); });
  const p1 = settleProbesForList(); await flush();
  mock.timers.tick(PROBE_TIMEOUT_MS); await flush(); await p1;
  assert.deepEqual(state(), [false, "前の答え"]); // 時間切れを「使える」で控えに入れない
  // 次の一覧は、上限を過ぎた確かめに合流せず新しく確かめる
  set(async () => { calls++; return { ok: true, path: "/x/codex", source: "PATH" }; });
  await settleProbesForList();
  assert.equal(calls, 2);
  assert.deepEqual(state(), [true, null]);
  hang[0]!(); await flush(); // 古い確かめが後から投げても、新しい答えを壊さない
  assert.deepEqual(state(), [true, null]);
}, 50));

test("控えが無く時間切れなら「使える」。後から答えが変われば一覧も変わる", () => withProbe(async (set) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let late!: () => void;
  set(() => new Promise((r) => { late = () => r({ ok: false, reason: "遅れた理由" }); }));
  const p = settleProbesForList(); await flush();
  mock.timers.tick(PROBE_TIMEOUT_MS); await flush(); await p;
  assert.deepEqual(state(), [true, null]);
  late(); await flush();
  assert.deepEqual(state(), [false, "遅れた理由"]);
}));

test("同時 20 回で確かめは 1 つ。投げても全員に答えが返る", () => withProbe(async (set) => {
  let calls = 0;
  set(async () => { calls++; await flush(); throw new Error("壊れた"); });
  await Promise.all(Array.from({ length: 20 }, () => settleProbesForList()));
  assert.equal(calls, 1);
  assert.equal(state()[0], false);
  assert.match(String(state()[1]), /壊れた/);
}));

test("起動・復帰は、前に始まった確かめに合流せず新しく確かめる", () => withProbe(async (set) => {
  let calls = 0; const rel: Array<(r: { ok: false; reason: string }) => void> = [];
  set(() => { calls++; return new Promise((r) => { rel.push(r as never); }); });
  const list = settleProbesForList(); await flush();
  const boot = probeAgentsFresh(); await flush();
  assert.equal(calls, 2);
  rel[1]!({ ok: false, reason: "新しい" }); await boot;
  assert.deepEqual(state(), [false, "新しい"]);
  rel[0]!({ ok: false, reason: "古い" }); await list;
  assert.deepEqual(state(), [false, "新しい"]); // 先に始まった古い確かめの答えで上書きしない
  void probeAgents;
}));

test("確かめの最中に設定が替わった時、古い設定の答えを控えに入れない", () => withProbe(async (set) => {
  let rel!: (r: { ok: true; path: string; source: string }) => void;
  set(() => new Promise((r) => { rel = r as never; }));
  const p = settleProbesForList(); await flush();
  invalidateProbes(); // 設定の替わり
  set(async () => ({ ok: true, path: "/new/codex", source: "config" }));
  rel({ ok: true, path: "/old/codex", source: "config" });
  await p; await flush();
  const { executableFor } = await import("../src/agents/registry.js");
  // 古い設定の答えは控えに入っていない
  assert.notEqual(executableFor("codex", { path: "claude", source: "PATH" }).path, "/old/codex");
  await settleProbesForList();
  assert.equal(executableFor("codex", { path: "claude", source: "PATH" }).path, "/new/codex");
}));
