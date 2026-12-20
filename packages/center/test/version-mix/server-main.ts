// 今の Server（develop の daemon）を別の process で起こす。引数: <config> <repo の root>。SIGTERM で止める。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [configPath, root] = process.argv.slice(2);
const { startDaemon } = await import(pathToFileURL(join(root!, "packages/server/server/utils/bantou/daemon.ts")).href);
const d = await startDaemon(configPath!, { machineId: () => "vmixnew", serverVersion: "2.6.0", startMcp: async () => ({ port: 1, close: async () => {} }) });
console.log(`名前: ${d.name}`);
console.log("常駐開始: ");
process.once("SIGTERM", () => void d.stop().then(() => process.exit(0)));
