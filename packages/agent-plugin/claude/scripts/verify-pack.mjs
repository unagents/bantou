#!/usr/bin/env node
/**
 * dist/ の tar.gz を OS の一時ディレクトリ（リポジトリの外）へ展開し、
 * Node と Bun の両方で、展開先だけを見て manifest と入口の named export を確認する。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
const archives = readdirSync(dist).filter((n) => n.endsWith(".tar.gz"));
if (archives.length !== 1) {
  console.error(`verify: expected one tar.gz in dist/, found ${archives.join(",") || "(none)"}`);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "bantou-claude-pack-"));
let code = 0;
try {
  const untar = spawnSync("/usr/bin/tar", ["-xzf", resolve(dist, archives[0]), "-C", dir], { stdio: "inherit" });
  if (untar.status !== 0) process.exit(untar.status ?? 1);
  const checker = join(dir, "check.mjs");
  writeFileSync(checker, [
    'import { readFileSync } from "node:fs";',
    'import { pathToFileURL } from "node:url";',
    'const root = new URL("./", import.meta.url);',
    'const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));',
    'const agent = manifest.agents.claude;',
    'const entry = agent.entry.startsWith("./") ? agent.entry.slice(2) : agent.entry;',
    'const mod = await import(pathToFileURL(new URL(entry, root).pathname).href);',
    'const mark = Symbol.for("kuroco.framework.modelExport");',
    'const keys = agent.models.map((m) => m.key);',
    'const missing = keys.filter((key) => {',
    '  const exp = Object.prototype.hasOwnProperty.call(mod, key) ? mod[key] : undefined;',
    '  return typeof exp !== "function" || exp[mark] !== 1;',
    '});',
    'if (missing.length > 0) {',
    '  console.error("verify: missing or unmarked exports: " + missing.join(", "));',
    '  process.exit(1);',
    '}',
    'console.log("verify: ok runtime=" + (typeof Bun === "undefined" ? "node" : "bun") + " keys=" + keys.join(","));',
    "",
  ].join("\n"));
  for (const cmd of ["node", "bun"]) {
    const r = spawnSync(cmd, [checker], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    });
    process.stdout.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    if (r.status !== 0) {
      console.error(`verify: ${cmd} exit ${r.status}`);
      code = r.status ?? 1;
      break;
    }
  }
  if (code === 0) {
    console.log("verify: createAgent/loadAgent were not called. loadAgent only accepts https (checkHttpsUrl) and fetches the archive. createAgent reads a management manifest with an absolute entry under agentsDir, and runtime/dist/src/sdk.js bare-imports @kuroco/contract, which a clean extract does not contain. The entry checks createAgent performs (file URL import, own-property key, Symbol.for('kuroco.framework.modelExport') === 1) are done here without the runtime package.");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
