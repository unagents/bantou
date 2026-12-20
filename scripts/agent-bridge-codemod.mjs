#!/usr/bin/env node
/**
 * agent-runtime / agent-plugins を packages/agent-bridge へ集約した（Issue #21）後の、進行中の branch の書き換え。
 * 使い方（branch に develop を merge した後、repo root で 1 回）: node scripts/agent-bridge-codemod.mjs [--dry]
 * 何度流しても同じ結果。依存は node の標準だけ。やる事:
 *   1. 旧い dir に残った file を git mv で新しい dir へ（merge が追えなかった物）
 *   2. 旧い package 名・path・JAI script の path を書き換え（docs/ の経緯の記録と、この script 自身は除く）
 *   3. package.json の依存の重なりを 1 つにする
 * 流した後に必要な事: bun install（bun.lock を作り直す）→ 各 package の typecheck と test。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const dry = process.argv.includes("--dry");
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const root = git("rev-parse", "--show-toplevel").trim();
process.chdir(root);
const R = "agent-" + "runtime", P = "agent-" + "plugins";
const log = (m) => console.log(m);

// 1. 旧い dir の file の移動
const MOVES = [
  [`packages/${R}/src/`, "packages/agent-bridge/src/runtime/"],
  [`packages/${R}/test/`, "packages/agent-bridge/test/runtime/"],
  [`packages/${P}/src/`, "packages/agent-bridge/src/plugins/"],
  [`packages/${P}/test/`, "packages/agent-bridge/test/plugins/"],
  [`packages/${P}/scripts/build-jai-models.ts`, "packages/agent-bridge/scripts/jai/models.ts"],
  ["scripts/jai-sdk.mjs", "packages/agent-bridge/scripts/jai/sdk.mjs"],
  ["scripts/jai-sdk.lock.json", "packages/agent-bridge/scripts/jai/sdk.lock.json"],
  ["packages/center/scripts/stage-jai-addon.ts", "packages/agent-bridge/scripts/jai/stage.ts"],
  ["packages/center/scripts/jai-sdk-check.ts", "packages/agent-bridge/scripts/jai/check.ts"],
];
const moved = [];
for (const f of git("ls-files", "-z").split("\0").filter(Boolean)) {
  for (const [from, to] of MOVES) {
    if (f === from || (from.endsWith("/") && f.startsWith(from))) {
      const dest = from.endsWith("/") ? to + f.slice(from.length) : to;
      if (existsSync(dest)) { log(`SKIP（移動先に在る。手で統合）: ${f} -> ${dest}`); break; }
      log(`mv ${f} -> ${dest}`);
      if (!dry) { mkdirSync(dirname(dest), { recursive: true }); git("mv", f, dest); }
      moved.push(dest);
      break;
    }
  }
}
// 旧い package.json / tsconfig は、新しい物が在れば捨てる（bridge 側が正）
for (const p of [R, P]) for (const f of ["package.json", "tsconfig.json"]) {
  const old = `packages/${p}/${f}`;
  if (existsSync(old) && existsSync(`packages/agent-bridge/${f}`)) { log(`git rm ${old}`); if (!dry) git("rm", "-q", "-f", old); }
}

// 2. 文字列の書き換え
const SUB = "manifest|catalog|model-list|events|process|testing";
const RULES = [
  [new RegExp(`@agent-hand/bantou-${R}/(${SUB})"`, "g"), '@agent-hand/bantou-agent-bridge/runtime/$1"'],
  [new RegExp(`@agent-hand/bantou-${R}"`, "g"), '@agent-hand/bantou-agent-bridge/runtime"'],
  [new RegExp(`@agent-hand/bantou-${P}/catalogs"`, "g"), '@agent-hand/bantou-agent-bridge/plugins/catalogs"'],
  [new RegExp(`@agent-hand/bantou-${P}"`, "g"), '@agent-hand/bantou-agent-bridge/plugins"'],
  [new RegExp(`packages/${R}/src`, "g"), "packages/agent-bridge/src/runtime"],
  [new RegExp(`packages/${R}/test`, "g"), "packages/agent-bridge/test/runtime"],
  [new RegExp(`packages/${P}/src`, "g"), "packages/agent-bridge/src/plugins"],
  [new RegExp(`packages/${P}/test`, "g"), "packages/agent-bridge/test/plugins"],
  [new RegExp(`packages/${P}/scripts/build-jai-models\\.ts`, "g"), "packages/agent-bridge/scripts/jai/models.ts"],
  [/packages\/agent-bridge\/scripts\/build-jai-models\.ts/g, "packages/agent-bridge/scripts/jai/models.ts"],
  [/(?<![\w/.-])scripts\/jai-sdk\.mjs/g, "packages/agent-bridge/scripts/jai/sdk.mjs"],
  [/(?<![\w/.-])scripts\/jai-sdk\.lock\.json/g, "packages/agent-bridge/scripts/jai/sdk.lock.json"],
  [/packages\/center\/scripts\/stage-jai-addon\.ts/g, "packages/agent-bridge/scripts/jai/stage.ts"],
];
// bridge の中の相対 import（旧い test は "../src/x"、plugins の src は runtime を package 名で読んでいた）
const bridgeRel = (f, s) => {
  if (f.startsWith("packages/agent-bridge/test/runtime/")) s = s.replace(/(from\s+|import\()"\.\.\/src\//g, '$1"../../src/runtime/');
  if (f.startsWith("packages/agent-bridge/test/plugins/")) s = s.replace(/(from\s+|import\()"\.\.\/src\//g, '$1"../../src/plugins/').replace(/"\.\.\/scripts\/build-jai-models\.ts"/g, '"../../scripts/jai/models.ts"');
  if (f.startsWith("packages/agent-bridge/src/plugins/")) {
    const depth = f.slice("packages/agent-bridge/src/plugins/".length).split("/").length - 1;
    const up = "../".repeat(depth + 1) + "runtime/";
    s = s.replace(new RegExp(`"@agent-hand/bantou-agent-bridge/runtime/(${SUB})"`, "g"), (_, m) => `"${up}${m}.ts"`).replace(/"@agent-hand\/bantou-agent-bridge\/runtime"/g, `"${up}index.ts"`);
  }
  return s;
};
const SKIP = (f) => f.startsWith("docs/") || f === "bun.lock" || f === "scripts/agent-bridge-codemod.mjs" || /\.(png|jpg|ico|icns|woff2?|gz|tgz|node)$/.test(f);
let changed = 0;
for (const f of git("ls-files", "-z").split("\0").filter(Boolean)) {
  const path = dry && moved.length ? f : f;
  if (SKIP(f) || !existsSync(path) || statSync(path).isDirectory()) continue;
  const buf = readFileSync(path);
  if (buf.includes(0)) continue;
  const before = buf.toString("utf8");
  let s = before;
  for (const [re, to] of RULES) s = s.replace(re, to);
  s = bridgeRel(f, s);
  if (f.endsWith("package.json")) s = dedupeDeps(s);
  if (s !== before) { changed++; log(`rewrite ${f}`); if (!dry) writeFileSync(path, s); }
}
// 3. 同じ依存を 2 回書いた package.json（旧い 2 つが 1 つになった結果）を 1 つにする
function dedupeDeps(text) {
  const out = []; const seen = new Set(); let section = null;
  for (let line of text.split("\n")) {
    const sec = /^\s*"(dependencies|devDependencies|peerDependencies|optionalDependencies)":\s*\{/.exec(line);
    if (sec) { section = sec[1]; seen.clear(); }
    else if (/^\s*\}/.test(line)) section = null;
    else if (section) {
      const m = /^\s*"([^"]+)":/.exec(line);
      if (m && /bantou-agent-bridge/.test(m[1])) { if (seen.has("bridge")) continue; seen.add("bridge"); line = line.replace(/"@agent-hand\/bantou-agent-bridge\/(runtime|plugins)(\/[^"]*)?"/, '"@agent-hand/bantou-agent-bridge"'); }
    }
    out.push(line);
  }
  return out.join("\n");
}
log(`${dry ? "(dry) " : ""}moved ${moved.length}, rewritten ${changed}。次: bun install → 各 package の typecheck と test`);
