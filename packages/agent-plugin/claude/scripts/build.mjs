#!/usr/bin/env node
/**
 * Claude agent plugin の配布入口を 1 本の ESM にする。
 * 入口 source は `export const modelFor = (value) => defineModel(...)` を出す。
 * manifest の各 key の named export は、この script が作る薄い入口で、key の value を束ねて付ける。
 *
 * 入口の差し替え: 第1引数、または環境変数 BANTOU_CLAUDE_ENTRY（pack 内相対。既定 src/claude.ts）。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entryRel = process.argv[2] || process.env.BANTOU_CLAUDE_ENTRY || "src/claude.ts";
if (entryRel.includes("\0") || entryRel.startsWith("/") || entryRel.split("/").includes("..")) {
  console.error(`build: entry path is not pack-relative: ${entryRel}`);
  process.exit(1);
}
const entry = resolve(root, entryRel);
const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
const agent = manifest?.agents?.claude;
if (!agent || !Array.isArray(agent.models) || agent.models.length === 0) {
  console.error("build: manifest.agents.claude.models is missing");
  process.exit(1);
}
const keys = agent.models.map((m) => m.key);
const outName = agent.entry?.startsWith("./") ? agent.entry.slice(2) : agent.entry;
if (outName !== "claude.mjs") {
  console.error(`build: agents.claude.entry must be ./claude.mjs (got ${agent.entry})`);
  process.exit(1);
}

const genDir = resolve(root, ".tmp-c");
mkdirSync(genDir, { recursive: true });
const gen = resolve(genDir, "generated-entry.mjs");
let spec = relative(genDir, entry).replaceAll("\\", "/");
if (!spec.startsWith(".")) spec = `./${spec}`;
// 同じ value の key（alias）は同じ export を共有する
const values = [...new Set(agent.models.map((m) => m.value))];
writeFileSync(gen, [
  `import { modelFor } from ${JSON.stringify(spec)};`,
  ...values.map((value, i) => `const m${i} = modelFor(${JSON.stringify(value)});`),
  ...agent.models.map((m) => `export { m${values.indexOf(m.value)} as ${JSON.stringify(m.key)} };`),
  "",
].join("\n"));

const outDir = resolve(root, "dist/pack");
mkdirSync(outDir, { recursive: true });
const outfile = resolve(outDir, outName);
const built = spawnSync(process.env.BUN ?? "bun", [
  "build", gen, "--target=node", "--format=esm", "--packages=bundle", `--outfile=${outfile}`,
], { stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

writeFileSync(resolve(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

const { validateAssetManifest, isModelExport } = await import(
  pathToFileURL(resolve(root, "vendor/kuroco-contract/dist/src/index.js")).href,
);
const checked = validateAssetManifest(JSON.parse(readFileSync(resolve(outDir, "manifest.json"), "utf8")));
if (!checked.ok) {
  console.error("build: manifest failed validateAssetManifest");
  console.error(JSON.stringify(checked.issues, null, 2));
  process.exit(1);
}

const text = readFileSync(outfile, "utf8");
const specifiers = new Set();
for (const re of [/\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /^\s*import\s*['"]([^'"]+)['"]/gm]) {
  for (const hit of text.matchAll(re)) specifiers.add(hit[1]);
}
const bare = [...specifiers].filter((s) => !s.startsWith("node:") && !s.startsWith(".") && !s.startsWith("/") && !s.startsWith("file:"));
if (bare.length > 0) {
  console.error(`build: bare imports other than node: remain: ${bare.join(", ")}`);
  process.exit(1);
}

const mod = await import(pathToFileURL(outfile).href);
for (const key of keys) {
  if (!Object.prototype.hasOwnProperty.call(mod, key) || !isModelExport(mod[key])) {
    console.error(`build: export ${JSON.stringify(key)} is missing or isModelExport is false`);
    process.exit(1);
  }
}
console.log(`build: ok ${outfile} keys=${keys.join(",")}`);
