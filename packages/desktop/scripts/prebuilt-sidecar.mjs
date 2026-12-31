// Mac の正式な build で、center の sidecar を 1 回だけ作って使い回す為の記録（#276。docs/ops/release-by-os.md）。
// 使い方: node scripts/prebuilt-sidecar.mjs write|check
//   write: packages/center の build:mac:arm64 が build の後に流す。作った時の commit・app の版・hash を binaries/ に書く
//   check: packages/desktop の build:mac:arm64 が build の前に流す。今の commit の物でない・記録と違う時は止める（古い sidecar を入れない）
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const binariesDir = join(desktopDir, "src-tauri", "binaries");
const TRIPLE = "aarch64-apple-darwin";
const RECORD = join(binariesDir, `sidecar-${TRIPLE}.json`);

/** 今の commit と、今 binaries/ に在る物。 */
function current() {
  const files = {};
  for (const name of ["bantou-center", "bantou-pty-wrapper"]) {
    const file = `${name}-${TRIPLE}`;
    files[file] = createHash("sha256").update(readFileSync(join(binariesDir, file))).digest("hex");
  }
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: desktopDir, encoding: "utf8" }).trim();
  const { version } = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
  return `${JSON.stringify({ version, commit, files }, null, 2)}\n`;
}

const mode = process.argv[2];
try {
  if (mode === "write") writeFileSync(RECORD, current());
  else if (mode !== "check") throw new Error("usage: prebuilt-sidecar.mjs write|check");
  else if (readFileSync(RECORD, "utf8") !== current()) throw new Error("sidecar が、今の commit で作った物と違う");
} catch (e) {
  console.error(`prebuilt-sidecar: ${e.message}${mode === "check" ? "（先に packages/center で npm run build:mac:arm64 を流す）" : ""}`);
  process.exit(1);
}
