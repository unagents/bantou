#!/usr/bin/env node
/**
 * agent-runtime / agent-plugins を packages/agent-bridge へ集約した（Issue #21）後の、進行中の branch の書き換え。
 * 使い方（branch に develop を merge した後、repo root で 1 回）: node scripts/agent-bridge-codemod.mjs [--dry]
 * 何度流しても同じ結果。依存は node の標準だけ。やる事:
 *   1. 旧い dir に残った file を git mv で新しい dir へ（merge が追えなかった物）
 *   2. 旧い package 名・path・JAI script の path を書き換え（docs/ の経緯の記録・.github/（CI は bridge 側の物をそのまま取る）・この script 自身は除く）
 *   3. package.json の依存の重なりを 1 つにする
 * 流す所: 「develop を merge して conflict を解いている途中」（旧い package.json が HEAD に在る間。exports を写す為）。
 * 手で先に解く物: package.json の依存行（bridge を 1 行）・bun.lock（ours を取って bun install）。
 * 流した後に必要な事: bun install（bun.lock を作り直す）→ 各 package の typecheck と test。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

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
  [new RegExp(`@agent-hand/bantou-${R}/([\\w./-]+)"`, "g"), '@agent-hand/bantou-agent-bridge/runtime/$1"'],
  [new RegExp(`@agent-hand/bantou-${R}"`, "g"), '@agent-hand/bantou-agent-bridge/runtime"'],
  [new RegExp(`@agent-hand/bantou-${P}/([\\w./-]+)"`, "g"), '@agent-hand/bantou-agent-bridge/plugins/$1"'],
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
  // packages/ を前に持たない path（コメント・相対 path の中）。`agent-bridge/plugins/src/...` にならないよう、dir の形を先に直す
  [new RegExp(`(?<![\\w@-])${R}/(src|test)\\b`, "g"), "agent-bridge/$1/runtime"],
  [new RegExp(`(?<![\\w@-])${P}/(src|test)\\b`, "g"), "agent-bridge/$1/plugins"],
  // path を join("..", "agent-plugins", "test", ...) のように分けて組む fixture
  [new RegExp(`"${R}",\\s*"(src|test)"`, "g"), '"agent-bridge", "$1", "runtime"'],
  [new RegExp(`"${P}",\\s*"(src|test)"`, "g"), '"agent-bridge", "$1", "plugins"'],
  // コメント・文の中の名前（上の規則の後。docs/ の経緯は対象外）
  [new RegExp(`(?<![\\w/@.-])${R}(?![\\w-]|\\.md)`, "g"), "agent-bridge/runtime"],
  [new RegExp(`(?<![\\w/@.-])${P}(?![\\w-]|\\.md)`, "g"), "agent-bridge/plugins"],
];
// bridge の中の相対 import は、旧い場所から見た相手を新しい場所へ写して、相対 path を作り直す（新しい場所から見て在る物は触らない）。
const dirMoves = MOVES.filter(([from]) => from.endsWith("/"));
const newPathOf = (old) => { for (const [from, to] of MOVES) { if (old === from) return to; if (from.endsWith("/") && old.startsWith(from)) return to + old.slice(from.length); } return old; };
const oldPathOf = (nw) => { for (const [from, to] of dirMoves) if (nw.startsWith(to)) return from + nw.slice(to.length); return nw; };
const SPEC = /((?:from|import)\s*\(?\s*)"(\.{1,2}\/[^"]+)"/g;
const bridgeRel = (f, s) => {
  if (!f.startsWith("packages/agent-bridge/")) return s;
  // new URL("../../src/claude/x.ts", import.meta.url) のような文字列で組む path（test/plugins の下）
  if (f.startsWith("packages/agent-bridge/test/plugins/")) s = s.replace(/new URL\("\.\.\/\.\.\/src\//g, 'new URL("../../../src/plugins/');
  const oldDir = dirname(oldPathOf(f));
  return s.replace(SPEC, (all, pre, spec) => {
    if (existsSync(join(dirname(f), spec))) return all;
    const target = newPathOf(join(oldDir, spec));
    if (!existsSync(target)) return all;
    let rel = relative(dirname(f), target).split(sep).join("/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    return `${pre}"${rel}"`;
  });
};
// plugins の src が runtime を package 名で読んでいた物は、相対 path にする（bridge の中は package 名で自分を読まない）
const selfRel = (f, s) => {
  if (!f.startsWith("packages/agent-bridge/src/plugins/")) return s;
  const depth = f.slice("packages/agent-bridge/src/plugins/".length).split("/").length - 1;
  const up = "../".repeat(depth + 1) + "runtime/";
  return s.replace(/"@agent-hand\/bantou-agent-bridge\/runtime\/([\w./-]+)"/g, (_, m) => `"${up}${m}${existsSync(join(dirname(f), up + m + ".ts")) || !existsSync(join(dirname(f), up + m)) ? ".ts" : "/index.ts"}"`).replace(/"@agent-hand\/bantou-agent-bridge\/runtime"/g, `"${up}index.ts"`);
};
// "x.ts" が無くて "x/index.ts" が在る物は、index へ向ける（旧い package の exports は dir の index を指していた）
const dirIndex = (f, s) => !f.startsWith("packages/agent-bridge/") ? s : s.replace(/((?:from|import)\s*\(?\s*)"(\.{1,2}\/[^"]+)\.ts"/g, (all, pre, spec) =>
  !existsSync(join(dirname(f), spec + ".ts")) && existsSync(join(dirname(f), spec, "index.ts")) ? `${pre}"${spec}/index.ts"` : all);
const SKIP = (f) => f.startsWith("docs/") || f.startsWith(".github/") || f === "bun.lock" || f === "scripts/agent-bridge-codemod.mjs" || /\.(png|jpg|ico|icns|woff2?|gz|tgz|node)$/.test(f);
let changed = 0;
for (const f of git("ls-files", "-z").split("\0").filter(Boolean)) {
  const path = dry && moved.length ? f : f;
  if (SKIP(f) || !existsSync(path) || statSync(path).isDirectory()) continue;
  const buf = readFileSync(path);
  if (buf.includes(0)) continue;
  const before = buf.toString("utf8");
  let s = before;
  for (const [re, to] of RULES) s = s.replace(re, to);
  s = dirIndex(f, selfRel(f, bridgeRel(f, s)));
  if (f.endsWith("package.json")) s = dedupeDeps(s);
  if (s !== before) { changed++; log(`rewrite ${f}`); if (!dry) writeFileSync(path, s); }
}
// 2b. 旧い package.json（HEAD）が足していた exports を bridge の package.json へ写す（無い物だけ。何度流しても同じ）
for (const [pkg, kind] of [[R, "runtime"], [P, "plugins"]]) {
  let old; try { old = JSON.parse(git("show", `HEAD:packages/${pkg}/package.json`)).exports ?? {}; } catch { continue; }
  const file = "packages/agent-bridge/package.json";
  if (!existsSync(file)) continue;
  const j = JSON.parse(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries(old)) {
    if (k === ".") continue;
    const key = `./${kind}/${k.slice(2)}`;
    if (!(key in j.exports) && typeof v === "string") { j.exports[key] = v.replace("./src/", `./src/${kind}/`); log(`exports += ${key}`); }
  }
  if (!dry) writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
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
