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
