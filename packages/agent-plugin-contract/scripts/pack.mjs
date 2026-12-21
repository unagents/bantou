// 版付きの契約成果物（tgz）を作る。公開はしない。使い方: node scripts/pack.mjs [outDir]
// package の version が契約の版（SUPPORTED_CONTRACT_VERSION）と一致する事を確かめてから npm pack する。
import { spawnSync } from "node:child_process";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
const m = /SUPPORTED_CONTRACT_VERSION = "([^"]+)"/.exec(readFileSync(resolve(root, "src/common.ts"), "utf8"));
if (!m || m[1] !== version) {
  console.error(`package version ${version} != contractVersion ${m?.[1]}`);
  process.exit(1);
}
const out = resolve(process.argv[2] ?? resolve(root, "dist"));
mkdirSync(out, { recursive: true });
const r = spawnSync("npm", ["pack", "--pack-destination", out], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
