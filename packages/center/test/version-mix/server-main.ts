// 今の Server（develop の daemon）を、別の process で起こす。引数: <config> <repo の root>。SIGTERM で止める。
// 環境変数 FAKE_LOG・FAKE_GATE があれば、codex の plugin を、門つきの偽の codex（fake-codex.mjs）で組む（config の agents.allowed に codex を入れておく）。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [configPath, root] = process.argv.slice(2);
const at = (f: string): Promise<any> => import(pathToFileURL(join(root!, "packages/server/server", f)).href);
let agents: unknown;
if (process.env.FAKE_LOG) {
  process.env.FAKE_CODEX_WORKER = pathToFileURL(join(root!, "packages/agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs")).href;
  const [{ loadConfig }, { createAgentHost }] = await Promise.all([at("config/config.ts"), at("worker/agents.ts")]);
  const config = await loadConfig(configPath!);
  const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
  // registry を丸ごと渡すと claude が config.session.claude（偽の claude）を使わず PATH の claude を探して失敗する。builtin で codex だけ替える
  agents = createAgentHost({ config, log: () => {}, builtin: { codex: { codexPath: process.execPath, prefixArgs: [join(import.meta.dirname, "fake-codex.mjs")], rpcTimeoutMs: 120_000 }, catalogs: { codex: catalog } } });
}
const { startDaemon } = await at("daemon/daemon.ts");
const d = await startDaemon(configPath!, { machineId: () => "vmixnew", serverVersion: "2.6.0", startMcp: async () => ({ port: 1, close: async () => {} }), ...(agents !== undefined ? { agents } : {}) });
console.log(`名前: ${d.name}`);
console.log("常駐開始: ");
process.once("SIGTERM", () => void d.stop().then(() => process.exit(0)));
