// #160: Server の AgentHost が claude 本体のモデル一覧を、能力の通知と launch の検査の両方で使う。
// 本物の claude は起こさない。agent-bridge の偽の claude（initialize にだけ答える）を起こす。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { isWorkerCapabilities } from "@agent-hand/bantou-protocol";
import { createAgentHost, type AgentHostOptions } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";

const FAKE = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/claude/fixtures/fake-claude-models.mjs", import.meta.url));
const ROWS = [
  { value: "default", displayName: "Default (recommended)" },
  { value: "opus", displayName: "Opus 5.6" },
  { value: "fable", displayName: "Fable 5.2" },
  { value: "sonnet", displayName: "Sonnet 5.6" },
  { value: "claude-opus-5-5", displayName: "Opus 5.5" },
];
const FIXED = ["sonnet", "opus", "haiku"];

const cfg = (env: Record<string, string>): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env }, update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed: ["claude"] },
});
const claude = (): AgentPlugin => ({
  manifest: {
    schemaVersion: 1, id: "claude", label: "claude", transport: "cli",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: "sonnet", models: FIXED.map((i) => ({ id: i, label: i, value: i })) },
  } as never,
  create: () => ({ probe: async () => ({ available: true }), start: () => { throw new Error("not used"); } }) as never,
});
const build = async (env: Record<string, string>, list: AgentHostOptions["claudeModelList"], logs: string[] = []) => {
  const host = createAgentHost({ config: cfg(env), log: (m) => logs.push(m), now: () => 0, registry: createRegistry([claude()]), ...(list !== undefined ? { claudeModelList: list } : {}) });
  await host.start();
  host.stop();
  return host;
};
const LIST = { claudePath: process.execPath, prefixArgs: [FAKE], timeoutMs: 5000 };

test("取れた一覧が能力の通知に載り、固定に無い id（fable・default・版つき）の launch の検査が通る", async () => {
  const host = await build({ FAKE_MODELS: JSON.stringify(ROWS) }, LIST);
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  const [a] = caps.agents;
  assert.deepEqual(a!.models.map((m) => m.modelId), ["default", "opus", "fable", "sonnet", "claude-opus-5-5", "haiku"]);
  assert.equal(a!.models.find((m) => m.modelId === "fable")!.label, "Fable 5.2");
  assert.equal(a!.defaultModelId, "sonnet", "推奨は固定のまま");
  for (const id of ["fable", "default", "claude-opus-5-5", "haiku"]) {
    assert.deepEqual(host.check("claude", id, { requireModel: true }), { ok: true, pluginId: "claude", modelId: id, modelValue: id });
  }
  const no = host.check("claude", "nope", { requireModel: true });
  assert.equal(no.ok, false);
  assert.equal(!no.ok && no.code, "model_unknown");
});

test("取得が失敗しても起動は続き、固定の一覧で答える。理由は log に残る", async () => {
  const logs: string[] = [];
  const host = await build({ FAKE_MODELS_MODE: "error" }, LIST, logs);
  const caps = host.workerCapabilities();
  assert.ok(isWorkerCapabilities(caps));
  assert.deepEqual(caps.agents[0]!.models.map((m) => m.modelId), FIXED);
  const r = host.check("claude", "fable", { requireModel: true });
  assert.equal(!r.ok && r.code, "model_unknown");
  assert.equal(host.check("claude", "sonnet", { requireModel: true }).ok, true);
  assert.ok(logs.some((l) => l.includes("using fixed catalog only")), logs.join(" / "));
});

test("registry を渡し、取得を明示しない時は取らない（固定の一覧のまま）。false でも同じ", async () => {
  for (const list of [undefined, false] as const) {
    const host = await build({ FAKE_MODELS: JSON.stringify(ROWS) }, list);
    assert.deepEqual(host.workerCapabilities().agents[0]!.models.map((m) => m.modelId), FIXED);
  }
});
