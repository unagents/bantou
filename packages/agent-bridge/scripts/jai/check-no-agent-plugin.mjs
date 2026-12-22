#!/usr/bin/env node
/**
 * 本体の配布候補（.app・更新の tar・Center の単体実行ファイル・server の npm tgz・dir）に、公式・私有のアダプタ（agent plugin）の実体が入っていない事を調べる（#82）。
 * check-no-jai-sdk.mjs とは別の script: あちらは SDK と認証情報の検査（SDK が手元に在る時だけ中身を見る）。こちらは SDK を要らず、目印の文字列だけで動く。node の標準の module と tar・unzip だけ。
 * 使い方: node check-no-agent-plugin.mjs [--warn|--strict] <成果物の path>...
 * 切り替え: 既定は warn（見つけた物を出して終了コード 0 で続ける）。--strict か env BANTOU_AGENT_PLUGIN_CHECK=strict で、見つければ終了コード 1。引数が env より優先。
 * JAI（#90 の検証まで本体に残る）の目印は別の区分。strict でも既定は警告のみで、--strict-jai か env BANTOU_AGENT_PLUGIN_CHECK_JAI=strict で対象にする。
 *   アダプタが packages/agent-plugin へ移る #82 の PR で、呼び出し側（release.sh）を strict にする。
 * 目印（file 名の path と、中身の文字列の両方）:
 *   path: packages/agent-plugin/ の下・official-support-agent・plugins/{claude,codex}/・agent-plugin/{claude,codex}/・{claude,codex}/plugin.{ts,js,mjs,cjs}
 *   中身: manifest の形（schemaVersion: 1, id: "claude"|"codex", label:…transport: "cli"|"native-sdk"）・入口の関数（createClaudePlugin・createCodexPlugin・startCodexAppServer）
 *   JAI 区分: path（plugins/jai/・agent-plugin/jai/・jai/plugin.*）・中身（JAI_AGENT_ID, label:・plugins/jai/plugin・createJaiPlugin・jaiProjectKeyPlace・旧名の jaiStudioProjectPresent）
 *   pluginId の宣言や official-support-agent の文字列は中身の目印にしない（Center 本体が公式の宣言として持つため）。
 * 出す物: 成果物の中の path と目印の種類。終了コード: 0 = 無い（warn では見つけても 0）、1 = 見つけた（strict）・成果物が無い・開けない（strict）、2 = 使い方の誤り。
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const A = "(?:claude|codex)";
export const NAME_RULES = [
  [/(^|\/)packages\/agent-plugin(\/|$)/, "packages/agent-plugin の path"],
  [/(^|\/)official-support-agent(\/|[-.@]|$)/, "official-support-agent（公式のアダプタの配布物）"],
  [new RegExp(`(^|/)plugins/${A}(/|$)`), "アダプタの dir（plugins/<id>/）"],
  [new RegExp(`(^|/)agent-plugin/${A}(/|$)`), "アダプタの dir（agent-plugin/<id>/）"],
  [new RegExp(`(^|/)${A}/plugin\\.(ts|js|mjs|cjs)$`), "アダプタの入口の file"],
];
// 中身の目印は「配布物の中に実体がある時だけ出る形」に絞る。Center 本体は公式の宣言（pluginId・配布元の名前）を持つので、それらの文字列は目印にしない。
export const CONTENT_RULES = [
  [/schemaVersion:\s*1,\s*id:\s*["'](?:claude|codex)["'],\s*label:[^]{0,120}transport:\s*["'](?:cli|native-sdk)["']/, "アダプタの manifest の宣言（claude・codex）"],
  [/\b(?:createClaudePlugin|createCodexPlugin|startCodexAppServer)\b/, "アダプタの入口の関数（claude・codex）"],
];
// JAI は #90 の実環境の検証まで本体に残る。strict の対象かは --strict-jai / env BANTOU_AGENT_PLUGIN_CHECK_JAI=strict で切り替える（既定は警告のみ）。
export const JAI_NAME_RULES = [
  [/(^|\/)plugins\/jai(\/|$)/, "JAI のアダプタの dir（plugins/jai/）"],
  [/(^|\/)agent-plugin\/jai(\/|$)/, "JAI のアダプタの dir（agent-plugin/jai/）"],
  [/(^|\/)jai\/plugin\.(ts|js|mjs|cjs)$/, "JAI のアダプタの入口の file"],
];
export const JAI_CONTENT_RULES = [
  [/\bJAI_AGENT_ID\s*,\s*label:/, "JAI の manifest の宣言"],
  [/plugins\/jai\/plugin/, "JAI の入口の path"],
  [/\b(?:createJaiPlugin|jaiProjectKeyPlace|jaiStudioProjectPresent)\b/, "JAI のアダプタの入口の関数"],
];
const MAX_READ = 400 * 1024 * 1024;
const ARCHIVE = /\.(tgz|tar\.gz|tar)$/;

export function scanPath(root, work) {
  const found = [], unopened = [];
  const add = (where, why, jai) => found.push({ where, why, jai });
  const visit = (path, shown) => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const n of readdirSync(path)) visit(join(path, n), `${shown}/${n}`);
      return;
    }
    for (const [re, why] of NAME_RULES) if (re.test(shown)) add(shown, `名前: ${why}`, false);
    for (const [re, why] of JAI_NAME_RULES) if (re.test(shown)) add(shown, `名前: ${why}`, true);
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
    let s;
    try {
      if (st.size > MAX_READ) throw new Error("too large");
      s = readFileSync(path).toString("latin1");
    } catch { unopened.push(shown); return; }
    for (const [re, why] of CONTENT_RULES) if (re.test(s)) add(shown, `中身: ${why}`, false);
    for (const [re, why] of JAI_CONTENT_RULES) if (re.test(s)) add(shown, `中身: ${why}`, true);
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

const USAGE = "usage: node check-no-agent-plugin.mjs [--warn|--strict] [--strict-jai] <path>...";
export function main(argv, env = process.env) {
  let mode = env.BANTOU_AGENT_PLUGIN_CHECK || "warn";
  let jaiStrict = env.BANTOU_AGENT_PLUGIN_CHECK_JAI === "strict";
  const paths = [];
  for (const a of argv) {
    if (a === "--strict") mode = "strict";
    else if (a === "--strict-jai") jaiStrict = true;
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
  for (const f of r.found) console.error(`check-no-agent-plugin: ${strict && f.jai && !jaiStrict ? "警告" : tag} ${f.where}（${f.why}）`);
  for (const u of r.unopened) console.error(`check-no-agent-plugin: ${tag} ${u}（開けないので調べられない。dmg は中の .app を渡す）`);
  const bad = r.found.length + r.unopened.length;
  const blocking = r.found.filter((f) => !f.jai || jaiStrict).length + r.unopened.length;
  if (blocking && strict) return 1;
  if (bad && strict) { console.error(`check-no-agent-plugin: JAI の物 ${bad} 件は警告のみ（#90 まで本体に残る。--strict-jai で対象にする）`); return 0; }
  if (bad) { console.error(`check-no-agent-plugin: 警告 ${bad} 件（warn なので続ける。#82 の移動の後は --strict）`); return 0; }
  console.log(`check-no-agent-plugin: OK（${paths.length} 件。モード ${mode}）`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exit(main(process.argv.slice(2)));
