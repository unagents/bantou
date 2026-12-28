// #160: Server の AgentHost は claude のモデルを manifest の固定の定義だけから答える（claude 本体からは取らない）。
// 能力の通知には版つきの実 ID だけを載せ、通称・default は launch の検査（check）でだけ通る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { isWorkerCapabilities } from "@agent-hand/bantou-protocol";
import { createAgentHost } from "../../server/worker/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../shared/utils/defaults";
import type { Config } from "../../shared/types/config";

const VERSIONED: [string, string][] = [
  ["claude-fable-5-2", "Fable 5.2"], ["claude-opus-5-6", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-6", "Sonnet 5.6"], ["claude-haiku-5-5", "Haiku 5.5"],
];
const LEGACY = ["sonnet", "opus", "haiku", "fable", "default"];
const FIXED = ["sonnet", "opus", "haiku"];

const cfg = (): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: {} }, update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed: ["claude"] },
});
const claude = (models: { id: string; label: string; value: string }[]): AgentPlugin => ({
  manifest: {
    schemaVersion: 1, id: "claude", label: "claude", transport: "cli",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: "sonnet", models },
  } as never,
  create: () => ({ probe: async () => ({ available: true }), start: () => { throw new Error("not used"); } }) as never,
});
const build = async (models: { id: string; label: string; value: string }[]) => {
  const host = createAgentHost({ config: cfg(), log: () => {}, now: () => 0, registry: createRegistry([claude(models)]) });
  await host.start();
  host.stop();
  return host;
};

test("能力の通知には版つきの実 ID だけが載り、通称・default は launch の検査でだけ通る", async () => {
  const host = await build([...VERSIONED.map(([id, label]) => ({ id, label, value: id })), ...LEGACY.map((id) => ({ id, label: id, value: id }))]);
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  const [a] = caps.agents;
  assert.deepEqual(a!.models.map((m) => m.modelId), VERSIONED.map(([id]) => id));
  assert.equal(a!.models.find((m) => m.modelId === "claude-opus-5-5")!.label, "Opus 5.5");
  assert.equal(a!.defaultModelId, undefined, "推奨（通称 sonnet）は載せる行に無いので通知に載せない");
  for (const id of ["fable", "default", "claude-opus-5-5", "haiku", "sonnet"]) {
    assert.deepEqual(host.check("claude", id, { requireModel: true }), { ok: true, pluginId: "claude", modelId: id, modelValue: id });
  }
  const no = host.check("claude", "nope", { requireModel: true });
  assert.equal(no.ok, false);
  assert.equal(!no.ok && no.code, "model_unknown");
});

test("版つきの行が無い定義では、default を除いた行を載せる（一覧を空にしない）", async () => {
  const host = await build([...FIXED, "default"].map((id) => ({ id, label: id, value: id })));
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  assert.deepEqual(caps.agents[0]!.models.map((m) => m.modelId), FIXED);
  const r = host.check("claude", "fable", { requireModel: true });
  assert.equal(!r.ok && r.code, "model_unknown");
  assert.equal(host.check("claude", "default", { requireModel: true }).ok, true);
});
