// 今の Server（develop の daemon）を別の process で起こす。引数: <config> <repo の root> [<偽の codex の呼ばれた記録の file>]。SIGTERM で止める。
// 3 つ目を渡すと、codex の plugin を偽の codex（fake-codex-count.mjs）で組む（config の agents.allowed に codex を入れておく）。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [configPath, root, codexLog] = process.argv.slice(2);
const at = (f: string): Promise<any> => import(pathToFileURL(join(root!, "packages/server/server/utils/bantou", f)).href);
let agents: unknown;
if (codexLog) {
  process.env.FAKE_CODEX_LOG = codexLog;
  process.env.FAKE_CODEX_WORKER = pathToFileURL(join(root!, "packages/agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs")).href;
  const [{ loadConfig }, { createAgentHost }, { createBuiltinRegistry }] = await Promise.all([at("config.ts"), at("agents.ts"), import("@agent-hand/bantou-agent-bridge/plugins")]);
  const config = await loadConfig(configPath!);
  const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
  const wrapper = join(import.meta.dirname, "fake-codex-count.mjs");
  const registry = createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [wrapper], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } });
  agents = createAgentHost({ config, log: () => {}, registry });
}
const { startDaemon } = await at("daemon.ts");
const d = await startDaemon(configPath!, { machineId: () => "vmixnew", serverVersion: "2.6.0", startMcp: async () => ({ port: 1, close: async () => {} }), ...(agents !== undefined ? { agents } : {}) });
console.log(`名前: ${d.name}`);
console.log("常駐開始: ");
process.once("SIGTERM", () => void d.stop().then(() => process.exit(0)));
