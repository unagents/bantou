// 入口 file（manifest.json の entry）を 1 本の ESM にまとめる。現行の実行部（packages/agent-bridge/src/plugins/claude）を取り込む。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const outfile = fileURLToPath(new URL(`../${manifest.entry}`, import.meta.url));
const r = spawnSync("bun", ["build", "src/claude.ts", "--target=node", "--format=esm", "--outfile", outfile], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
