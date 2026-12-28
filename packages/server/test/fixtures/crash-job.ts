// 親の server の代わり: Codex の fake app-server（と孫）を worker として起こし、running の記録に pid を残したまま居続ける。test が SIGKILL する。
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createAgentHost } from "../../server/worker/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../shared/utils/defaults";
import type { Config } from "../../shared/types/config";
import { createRunningBook } from "../../server/worker/running";
import { createWorkerJob } from "../../server/worker/worker";
const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });

const ws = process.argv[2]!;
const FAKE = fileURLToPath(new URL("../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const config: Config = {
  workspace: ws,
  broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
  mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2, env: { FAKE_MODE: "grandchild", FAKE_GCFILE: join(ws, "gc.pid") } },
  update: { ...DEFAULT_UPDATE },
  extraMcp: {},
  agents: { allowed: ["codex"] },
};
const host = createAgentHost({ config, log: () => {}, registry: createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } }) });
await host.start();
const running = createRunningBook(ws, () => {});
void createWorkerJob({ config, agents: host, running, mcpUrl: () => "http://127.0.0.1:1/mcp", sendToCap: async () => {}, makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }), log: () => {} },
  { workerId: "w-orph1", dir: join(ws, "cap-main", "w-orph1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go", agentSelection: sel("codex", "m1") }, "launch").start();
setInterval(() => {}, 1000);
