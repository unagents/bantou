// 実行子の entry file（dist/jai-session.mjs）を作る。Node で動く単一 file。SDK は入れない（実行の時に JAI_SDK_DIR から動的に読む）。
// 使い方: bun scripts/jai/build-jai-session.mjs [outfile]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const outfile = process.argv[2] ?? fileURLToPath(new URL("../../dist/jai-session.mjs", import.meta.url));
const r = spawnSync("bun", ["build", "src/plugins/jai/entry.ts", "--target=node", "--format=esm", "--outfile", outfile], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
