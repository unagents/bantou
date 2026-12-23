// JAI の実行子の entry を packages/server/bin/jai-session.mjs に作る（npm package に同梱するため）。
// 作るのは agent-bridge の共有の build 入口（packages/agent-bridge/scripts/jai/build-jai-session.mjs。`build:jai-session` と同じ物）で、ここは出力先を渡すだけ。
// SDK は bundle に入れない（実行子が実行の時に、host の置き場から動的に読む）。build / dev / prepack の先頭で実行する。bin/jai-session.mjs は .gitignore。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../agent-bridge/scripts/jai/build-jai-session.mjs", import.meta.url));
const outfile = fileURLToPath(new URL("../bin/jai-session.mjs", import.meta.url));
const r = spawnSync("bun", [script, outfile], { stdio: "inherit" });
if (r.error) {
  console.error(`JAI の実行子を build できない（bun が要る）: ${r.error.message}`);
  process.exit(1);
}
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`JAI の実行子を build: ${outfile}`);
