// Issue #85: Kuroco の Worker 接合口を createAgentHost へ載せる口。
// 載せるのは明示入力（builtin.extra）だけ。既定の registry には載らない。使えるのは agents.allowed に在る時だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentHandle, AgentInstance, RunRequest, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { loadConfig } from "../../../../server/utils/bantou/config";
import { kurocoWorkerPlugin, type KurocoWorkerChoice } from "../../../../server/utils/bantou/kuroco-worker";

const ID = "kuroco-fixture";
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "kuroco-m1" }] };

function fixturePlugin(starts: RunRequest[]) {
  const adapter = (_choice: KurocoWorkerChoice): AgentInstance => ({
    probe: async () => ({ available: true }),
    start(r: RunRequest): AgentHandle {
      starts.push(r);
      return {
        capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
        events: (async function* (): AsyncGenerator<RuntimeEvent> { yield { kind: "run_end", result: { outcome: "cancelled" } }; })(),
        send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "x" }),
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, close: async () => {},
      };
    },
  });
  return kurocoWorkerPlugin({ id: ID, label: "Kuroco fixture", choice: { agent: "fixture-agent", modelKey: "m1" }, catalog, adapter, resume: false, approval: false });
}

async function withConfig<T>(allowed: string[], f: (config: Awaited<ReturnType<typeof loadConfig>>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "bantou-kuroco-host-test-"));
  try {
    const ws = join(dir, "ws");
    await mkdir(ws, { recursive: true });
    const configPath = join(dir, "config.json");
    await writeFile(configPath, JSON.stringify({
      workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
      session: { claude: "/nonexistent/claude", maxParallel: 2 }, agents: { allowed },
    }));
    return await f(await loadConfig(configPath));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const NO_BUILTIN = { include: { claude: false, codex: false } } as const;

test("createAgentHost: builtin.extra で渡した時だけ registry に載り、allowed に在れば launch の検査を通り能力に出る", async () => {
  await withConfig([ID], async (config) => {
    const starts: RunRequest[] = [];
    const host = createAgentHost({ config, log: () => {}, jaiSessionEntry: null, builtin: { ...NO_BUILTIN, extra: [fixturePlugin(starts)] } });
    try {
      assert.ok(host.registry.ids().includes(ID));
      await host.start();
      assert.deepEqual(host.check(ID, "m1", { requireModel: true }), { ok: true, pluginId: ID, modelId: "m1", modelValue: "kuroco-m1" });
      const c = host.check(ID, "m9", { requireModel: true });
      assert.equal(c.ok === false && c.code, "model_unknown");
      const agent = host.workerCapabilities().agents.find((a) => a.pluginId === ID);
      assert.deepEqual(agent, { pluginId: ID, models: [{ modelId: "m1", label: "M1" }], defaultModelId: "m1" });
      assert.equal(starts.length, 0, "検査・能力の答えでは adapter を起動しない");
    } finally { host.stop(); }
  });
});

test("createAgentHost: 既定（extra を渡さない）では載らない。allowed に書いてあっても unknown で断る", async () => {
  await withConfig([ID], async (config) => {
    const host = createAgentHost({ config, log: () => {}, jaiSessionEntry: null, builtin: NO_BUILTIN });
    try {
      assert.equal(host.registry.ids().includes(ID), false);
      await host.start();
      const c = host.check(ID, "m1", { requireModel: true });
      assert.equal(c.ok === false && c.code, "unknown");
      assert.equal(host.workerCapabilities().agents.some((a) => a.pluginId === ID), false);
    } finally { host.stop(); }
  });
});

test("createAgentHost: extra で載せても allowed に無ければ not_allowed で断り、能力に出さない", async () => {
  await withConfig(["claude"], async (config) => {
    const starts: RunRequest[] = [];
    const host = createAgentHost({ config, log: () => {}, jaiSessionEntry: null, builtin: { ...NO_BUILTIN, extra: [fixturePlugin(starts)] } });
    try {
      await host.start();
      const c = host.check(ID, "m1", { requireModel: true });
      assert.equal(c.ok === false && c.code, "not_allowed");
      assert.equal(host.workerCapabilities().agents.some((a) => a.pluginId === ID), false);
      assert.equal(starts.length, 0);
    } finally { host.stop(); }
  });
});
