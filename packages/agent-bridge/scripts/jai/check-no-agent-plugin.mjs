#!/usr/bin/env node
/**
 * 本体の配布候補（.app・更新の tar・Center の単体実行ファイル・server の npm tgz・dir）に、公式・私有のアダプタ（agent plugin）の実体が入っていない事を調べる（#82）。
 * check-no-jai-sdk.mjs とは別の script: あちらは SDK と認証情報の検査（SDK が手元に在る時だけ中身を見る）。こちらは SDK を要らず、目印の文字列だけで動く。node の標準の module と tar・unzip だけ。
 * 使い方: node check-no-agent-plugin.mjs [--warn|--strict] <成果物の path>...
 * 切り替え: 既定は warn（見つけた物を出して終了コード 0 で続ける）。--strict か env BANTOU_AGENT_PLUGIN_CHECK=strict で、見つければ終了コード 1。引数が env より優先。
 *   アダプタが packages/agent-plugin へ移る #82 の PR で、呼び出し側（release.sh）を strict にする。
 * 目印（file 名の path と、中身の文字列の両方）:
 *   path: packages/agent-plugin/ の下・official-support-agent・plugins/{claude,codex,jai}/（アダプタの dir）・agent-plugin/{claude,codex,jai}/・{claude,codex,jai}/plugin.{ts,js,mjs}（入口の file）
 *   中身: pluginId の宣言（pluginId: "claude" 等）・manifest の宣言（id: "claude"|"codex" の次に label:、JAI_AGENT_ID, label:）・上の path の文字列（packages/agent-plugin/・official-support-agent・plugins/{claude,codex,jai}/plugin）
 * 出す物: 成果物の中の path と目印の種類。終了コード: 0 = 無い（warn では見つけても 0）、1 = 見つけた（strict）・成果物が無い・開けない（strict）、2 = 使い方の誤り。
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const A = "(?:claude|codex|jai)";
export const NAME_RULES = [
  [/(^|\/)packages\/agent-plugin(\/|$)/, "packages/agent-plugin の path"],
  [/(^|\/)official-support-agent(\/|[-.@]|$)/, "official-support-agent（公式のアダプタの配布物）"],
  [new RegExp(`(^|/)plugins/${A}(/|$)`), "アダプタの dir（plugins/<id>/）"],
  [new RegExp(`(^|/)agent-plugin/${A}(/|$)`), "アダプタの dir（agent-plugin/<id>/）"],
  [new RegExp(`(^|/)${A}/plugin\\.(ts|js|mjs|cjs)$`), "アダプタの入口の file"],
];
export const CONTENT_RULES = [
  [new RegExp(`\\bpluginId["']?\\s*[:=]\\s*["']${A}["']`), "pluginId の宣言"],
  [/\bid:\s*["'](?:claude|codex)["']\s*,\s*label:/, "アダプタの manifest の宣言（claude・codex）"],
  [/\bJAI_AGENT_ID\s*,\s*label:/, "アダプタの manifest の宣言（JAI）"],
  [/packages\/agent-plugin\//, "中身: packages/agent-plugin/ の path"],
  [/official-support-agent/, "中身: official-support-agent"],
  [new RegExp(`plugins/${A}/plugin`), "中身: アダプタの入口の path"],
];
const ARCHIVE = /\.(tgz|tar\.gz|tar)$/;

export function scanPath(root, work) {
  const found = [], unopened = [];
  const visit = (path, shown) => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const n of readdirSync(path)) visit(join(path, n), `${shown}/${n}`);
      return;
    }
    for (const [re, why] of NAME_RULES) if (re.test(shown)) found.push({ where: shown, why: `名前: ${why}` });
    if (/\.dmg$/.test(shown)) { unopened.push(shown); return; }
    if (ARCHIVE.test(shown) || /\.zip$/.test(shown)) {
      const out = mkdtempSync(join(work, "x-"));
      try {
        if (/\.zip$/.test(shown)) execFileSync("unzip", ["-q", path, "-d", out], { stdio: "ignore" });
        else execFileSync("tar", ["-xf", path, "-C", out], { stdio: "ignore" });
        visit(out, `${shown}!`);
      } catch { unopened.push(shown); }
      return;
    }
    if (st.size === 0) return;
    // 文字列の検索（単体実行ファイルも binary のまま latin1 で読む）
    const s = readFileSync(path).toString("latin1");
    for (const [re, why] of CONTENT_RULES) if (re.test(s)) found.push({ where: shown, why: `中身: ${why}` });
  };
  visit(root, basename(root));
  return { found, unopened };
}

export function checkArtifacts(paths, { cwd = process.cwd() } = {}) {
  const work = mkdtempSync(join(cwd, ".check-no-agent-plugin-"));
  const all = { found: [], unopened: [] };
  try {
    for (const p of paths) { const r = scanPath(p, work); all.found.push(...r.found); all.unopened.push(...r.unopened); }
  } finally { rmSync(work, { recursive: true, force: true }); }
  return all;
}

const USAGE = "usage: node check-no-agent-plugin.mjs [--warn|--strict] <path>...";
export function main(argv, env = process.env) {
  let mode = env.BANTOU_AGENT_PLUGIN_CHECK || "warn";
  const paths = [];
  for (const a of argv) {
    if (a === "--strict") mode = "strict";
    else if (a === "--warn") mode = "warn";
    else if (a.startsWith("--")) { console.error(USAGE); return 2; }
    else paths.push(a);
  }
  if (mode !== "warn" && mode !== "strict") { console.error(`check-no-agent-plugin: 切り替えの値が不正: ${mode}（warn か strict）`); return 2; }
  if (paths.length === 0) { console.error(USAGE); return 2; }
  const strict = mode === "strict";
  for (const p of paths) if (!existsSync(p)) { console.error(`check-no-agent-plugin: NG（成果物が無い: ${p}）`); return 1; }
  const r = checkArtifacts(paths);
  const tag = strict ? "NG" : "警告";
  for (const f of r.found) console.error(`check-no-agent-plugin: ${tag} ${f.where}（${f.why}）`);
  for (const u of r.unopened) console.error(`check-no-agent-plugin: ${tag} ${u}（開けないので調べられない。dmg は中の .app を渡す）`);
  const bad = r.found.length + r.unopened.length;
  if (bad && strict) return 1;
  if (bad) { console.error(`check-no-agent-plugin: 警告 ${bad} 件（warn なので続ける。#82 の移動の後は --strict）`); return 0; }
  console.log(`check-no-agent-plugin: OK（${paths.length} 件。モード ${mode}）`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exit(main(process.argv.slice(2)));
