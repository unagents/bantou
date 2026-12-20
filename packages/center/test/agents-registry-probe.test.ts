import { test } from "node:test";
import assert from "node:assert/strict";
import { agentDescriptors, listAgents, probeAgents, setClaudeCheck, setProbeForTest, setSharedRegistryOptions, sharedRegistry } from "../src/agents/registry.js";

test("probe 前の一覧は「使える」。確かめ済みの失敗は理由つき。claude は確かめ元の理由のまま", () => {
  setProbeForTest("codex", { ok: false, reason: "codex が見つからない" });
  setClaudeCheck(() => "claude の実行 file が見つからない: /x");
  const a = listAgents();
  assert.deepEqual(a.slice(0, 2).map((x) => [x.id, x.available, x.reason]), [["claude", false, "claude の実行 file が見つからない: /x"], ["codex", false, "codex が見つからない"]]);
  setClaudeCheck(null);
  setProbeForTest("codex", { ok: true, path: "codex", source: "test" });
});

test("同時に 10 回聞かれても確かめは 1 つ（同じ Promise）", async () => {
  const ps = Array.from({ length: 10 }, () => probeAgents());
  assert.ok(ps.every((p) => p === ps[0]));
  await Promise.all(ps);
});

test("能力の conversation は manifest の interactive から導く。偽の JAI の manifest が載る口がある", () => {
  assert.equal(listAgents().find((a) => a.id === "claude")?.capabilities?.conversation, sharedRegistry().manifest("claude").capabilities.interactive);
  setSharedRegistryOptions({ jai: { manifest: { schemaVersion: 1, id: "jai", label: "JAI", transport: "native-sdk", capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true }, catalog: null }, create: () => { throw new Error("not used"); } } });
  try {
    assert.equal(sharedRegistry().manifest("jai").label, "JAI");
    assert.ok(agentDescriptors().some((d) => d.id === "jai"));
  } finally { setSharedRegistryOptions({}); }
});

test("D80: 前の答えが無い最初の一覧は確かめを待ち、無い環境は「使えない + 理由」。2 回目は待たない", async () => {
  const { resetProbesForTest, settleProbesForList } = await import("../src/agents/registry.js");
  const codex = agentDescriptors().find((d) => d.id === "codex")!;
  const orig = codex.probe;
  try {
    resetProbesForTest();
    codex.probe = async () => ({ ok: false, reason: "codex の実行 file が見つからない" });
    await settleProbesForList();
    const c = listAgents().find((a) => a.id === "codex")!;
    assert.deepEqual([c.available, c.reason], [false, "codex の実行 file が見つからない"]);
    // 2 回目: 遅い確かめでも待たず、前の答えのまま
    let release!: () => void;
    codex.probe = () => new Promise((r) => { release = () => r({ ok: true, path: "/x/codex", source: "PATH" }); });
    const t0 = Date.now();
    await settleProbesForList();
    assert.ok(Date.now() - t0 < 200);
    assert.equal(listAgents().find((a) => a.id === "codex")!.available, false);
    release();
  } finally { codex.probe = orig; resetProbesForTest(); }
});

test("D80: 上限を過ぎたら「使える」。後から届いた答えは控えに入る。同時は 1 つ", async () => {
  const { resetProbesForTest, settleProbesForList } = await import("../src/agents/registry.js");
  const codex = agentDescriptors().find((d) => d.id === "codex")!;
  const orig = codex.probe;
  try {
    resetProbesForTest(50);
    let calls = 0; let late!: () => void;
    codex.probe = () => { calls++; return new Promise((r) => { late = () => r({ ok: false, reason: "遅れて届いた理由" }); }); };
    await Promise.all([settleProbesForList(), settleProbesForList(), settleProbesForList()]);
    assert.equal(calls, 1);
    assert.equal(listAgents().find((a) => a.id === "codex")!.available, true);
    late(); await new Promise((r) => setTimeout(r, 10));
    assert.equal(listAgents().find((a) => a.id === "codex")!.reason, "遅れて届いた理由");
  } finally { codex.probe = orig; resetProbesForTest(); }
});

test("D89: plugin の確かめの上限（CODEX_VERSION_TIMEOUT_MS）で出た「使えない」は、最初の一覧でも 2 回目でも外側の上限に負けない。外側まで過ぎた時だけ「使える」", async () => {
  const { mock } = await import("node:test");
  const { CODEX_VERSION_TIMEOUT_MS } = await import("@agent-hand/bantou-agent-bridge/plugins/codex");
  const { resetProbesForTest, settleProbesForList, PROBE_TIMEOUT_MS } = await import("../src/agents/registry.js");
  assert.equal(PROBE_TIMEOUT_MS, CODEX_VERSION_TIMEOUT_MS + 1000);
  const codex = agentDescriptors().find((d) => d.id === "codex")!;
  const orig = codex.probe;
  const flush = () => new Promise<void>((r) => setImmediate(r));
  const REASON = "codex --version が時間内に終わらない";
  // plugin の上限に着いた時に「使えない + 理由」を返す偽の確かめ（時計は偽。実際には待たない）
  const slowProbe = (afterMs: number) => () => new Promise<{ ok: false; reason: string }>((r) => { setTimeout(() => r({ ok: false, reason: REASON }), afterMs); });
  try {
    mock.timers.enable({ apis: ["setTimeout"] });
    for (const round of ["最初の一覧", "2 回目"]) {
      resetProbesForTest();
      if (round === "2 回目") { setProbeForTest("codex", { ok: false, reason: "前の答え" }); }
      codex.probe = slowProbe(CODEX_VERSION_TIMEOUT_MS + 500); // 上限の少し後（process の起動・後始末の分）に理由が届く
      const p = round === "最初の一覧" ? settleProbesForList() : probeAgents();
      await flush();
      let settled = false; void p.then(() => { settled = true; });
      mock.timers.tick(CODEX_VERSION_TIMEOUT_MS);
      await flush(); await flush();
      assert.equal(settled, false, `${round}: plugin の上限に着いただけで外側が「使える」にしてはいけない`);
      mock.timers.tick(500);
      await flush(); await flush();
      await p;
      const c = listAgents().find((a) => a.id === "codex")!;
      assert.deepEqual([round, c.available, c.reason], [round, false, REASON]);
    }
    // 外側の上限まで過ぎた時だけ「使える」
    resetProbesForTest();
    codex.probe = slowProbe(CODEX_VERSION_TIMEOUT_MS + 5000);
    const p = settleProbesForList();
    await flush();
    mock.timers.tick(PROBE_TIMEOUT_MS);
    await flush(); await flush();
    await p;
    assert.equal(listAgents().find((a) => a.id === "codex")!.available, true);
  } finally { mock.timers.reset(); codex.probe = orig; resetProbesForTest(); }
});
