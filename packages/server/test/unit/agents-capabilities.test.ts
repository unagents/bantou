// AP9-13: 能力の組み立て（上限・崩れた model・defaultModelId）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { isWorkerCapabilities, CAPABILITY_MAX_MODELS, CAPABILITY_MAX_AGENTS } from "@agent-hand/bantou-protocol";
import { createAgentHost } from "../../server/worker/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../shared/utils/defaults";
import type { Config } from "../../shared/types/config";

const cfg = (allowed: string[]): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2 }, update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed },
});
const plugin = (id: string, rec: string, ids: string[]): AgentPlugin => ({
  manifest: {
    schemaVersion: 1, id, label: id, transport: "cli",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: rec, models: ids.map((i) => ({ id: i, label: i, value: i })) },
  } as never,
  create: () => ({ probe: async () => ({ available: true }), start: () => { throw new Error("not used"); } }) as never,
});
// 実の registry は崩れた id を manifest の検証で弾く。別の版の bridge が通した場合に備え、検証を通さない registry でも見る
const rawRegistry = (plugins: AgentPlugin[]) => {
  const real = createRegistry(plugins.map((p) => ({ ...p, manifest: { ...p.manifest, catalog: { ...p.manifest.catalog!, models: [{ id: "ok0", label: "ok0", value: "ok0" }], recommendedModelId: "ok0" } } }))) as never as { ids(): string[]; manifest(id: string): unknown; create(id: string, d: never): unknown };
  return { ...real, ids: () => real.ids(), manifest: (id: string) => plugins.find((p) => p.manifest.id === id)!.manifest, create: real.create.bind(real) } as never;
};
const build = async (plugins: AgentPlugin[], logs: string[] = []) => {
  const host = createAgentHost({ config: cfg(plugins.map((p) => p.manifest.id)), log: (m) => logs.push(m), now: () => 0, registry: rawRegistry(plugins) });
  await host.start();
  host.stop();
  return host;
};

test("defaultModelId: Claude・Codex・JAI（合成）で、推奨が載せた models に在る時だけ載る", async () => {
  const host = await build([plugin("claude", "sonnet", ["opus", "sonnet"]), plugin("codex", "gpt-5.4", ["gpt-5.4"]), plugin("jai", "m1", ["m1", "m2"])]);
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  assert.deepEqual(caps.agents.map((a) => [a.pluginId, a.defaultModelId]), [["claude", "sonnet"], ["codex", "gpt-5.4"], ["jai", "m1"]]);
});

test("推奨が載せた models に無い（形が崩れて除かれた）時は defaultModelId を省く。他の model は残る", async () => {
  const host = await build([plugin("jai", "-bad", ["-bad", "ok"])]);
  const [a] = host.workerCapabilities().agents;
  assert.deepEqual(a!.models.map((m) => m.modelId), ["ok"]);
  assert.equal("defaultModelId" in a!, false);
  assert.ok(isWorkerCapabilities(host.workerCapabilities()));
});

test("崩れた model 1 つで能力全体が無効にならない。数は 1 回だけ log に残る", async () => {
  const logs: string[] = [];
  const host = await build([plugin("jai", "m1", ["m1", "bad id", "m1", "m2"]), plugin("codex", "c", ["c"])], logs);
  for (let i = 0; i < 3; i++) assert.ok(isWorkerCapabilities(host.workerCapabilities()));
  assert.deepEqual(host.workerCapabilities().agents.map((a) => a.models.length), [1, 2]);
  assert.equal(logs.filter((l) => l.includes("4 件中 2 件")).length, 1, "同じ内容は 1 回だけ");
});

test("上限（models 200・agents 16）で切り、何件中何件かを 1 回だけ残す", async () => {
  const logs: string[] = [];
  const many = Array.from({ length: CAPABILITY_MAX_MODELS + 5 }, (_, i) => `m${i}`);
  const host = await build([plugin("jai", "m0", many), ...Array.from({ length: CAPABILITY_MAX_AGENTS + 2 }, (_, i) => plugin(`p${String(i).padStart(2, "0")}`, "a", ["a"]))], logs);
  for (let i = 0; i < 3; i++) host.workerCapabilities();
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  assert.equal(caps.agents.length, CAPABILITY_MAX_AGENTS);
  assert.equal(logs.filter((l) => l.includes("agent 19 件中 16 件")).length, 1);
});
