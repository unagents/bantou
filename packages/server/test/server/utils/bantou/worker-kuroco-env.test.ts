// #135: in-process（transport: "sdk" = Kuroco 経由）の worker へは、Server の process.env・worker の印を写さず、config の session.env の明示分だけを渡す。
// SDK は偽（通信・配置・実 plugin の実行はしない）。cli の経路の env（process.env + session.env + 印）は worker-pin.test.ts が固定している。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { dropStateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

const INFO = { models: [{ key: "sonnet", value: "v-sonnet" }], defaultModel: "sonnet" };

async function launch(sessionEnv: Record<string, string>) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-kuroco-env-"));
  const calls: { name: string; options: Record<string, unknown> }[] = [];
  const sdk = {
    agents: { kagent: INFO },
    async createAgent(name: string, options: Record<string, unknown>) {
      calls.push({ name, options });
      return { sonnet: () => ({
        query: async function* () { yield { kind: "result", type: "success", sessionId: "ks-env", finalText: "done", structuredOutput: { lastType: "report", status: "success", content: "done" } }; },
        abort: async () => {},
      }) };
    },
  };
  const config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: sessionEnv },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed: ["kagent"] },
  } as unknown as Config;
  const host = createAgentHost({ config, log: () => {}, jaiSessionEntry: null, builtin: { include: { claude: false, codex: false } }, kurocoSdk: sdk } as never);
  await host.start();
  const sent: Array<CapMessage | CapReport> = [];
  const logs: string[] = [];
  const deps: WorkerDeps = {
    config, agents: host, mcpUrl: () => "http://127.0.0.1:1/mcp",
    sendToCap: async (_to, b) => { sent.push(b); },
    makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: (m) => { logs.push(m); },
  };
  const input: WorkerRunInput = {
    workerId: "w-kenv", dir: join(ws, "cap-main", "w-kenv"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c",
    agentSelection: { version: 1, pluginId: "kagent", modelId: "sonnet", agentOptions: {} } as never,
    mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go",
  };
  try {
    await new Promise<void>((r) => void createWorkerJob(deps, input, "launch", r).start());
  } finally {
    host.stop();
    dropStateStore(ws);
    await rm(ws, { recursive: true, force: true });
  }
  return { calls, sent, logs };
}

test("Kuroco 経由の worker: session.env が空なら Options に env を入れない（process.env・BANTOU_WORKER_ID を写さない）", async () => {
  const r = await launch({});
  assert.equal(r.calls.length, 1, r.logs.join("\n"));
  assert.equal(r.calls[0]!.name, "kagent");
  assert.equal(Object.hasOwn(r.calls[0]!.options, "env"), false);
  assert.deepEqual(r.sent, [{ status: "success", content: "done" }]);
});

test("Kuroco 経由の worker: session.env の明示分だけを渡す（process.env・BANTOU_WORKER_ID は足さない）", async () => {
  const r = await launch({ BT_SYNTHETIC: "1" });
  assert.equal(r.calls.length, 1, r.logs.join("\n"));
  assert.deepEqual(r.calls[0]!.options.env, { BT_SYNTHETIC: "1" });
  assert.deepEqual(r.sent, [{ status: "success", content: "done" }]);
});
