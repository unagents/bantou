// 採用済みの版の記録（adopted.json）。config.json と同じ dir に置く（workspace ではない）。
// 中身: {spec, version, at}。spec は npx の --package に渡す固定の spec（{version} や @latest を含まない）。
// 書く時: supervisor が、その版の子が ready になった後（初回の起動・更新の成功・引き継ぎを受けた時）。更新の失敗では書き換えない。
// 読む時: 起動入口（bin/bantou.mjs の既定の経路）。記録の版が自分と違えば、その版の supervisor を npx で起動する。
// 記録が壊れている時は投げる（latest や unit の版へは切り替えない）。node 組み込みのみを使う。
import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ADOPTED_FILE = "adopted.json";
export const DEFAULT_SPEC_TEMPLATE = "bantou@{version}";
/** 採用済みの版の取得（npx）の打ち切り。 */
const FETCH_TIMEOUT_MS = 300_000;

/** 記録の場所（config.json と同じ dir）。 */
export function adoptedPath(configPath) {
  return join(dirname(configPath), ADOPTED_FILE);
}

function invalidReason(spec, version) {
  if (typeof version !== "string" || version.length === 0 || version === "latest") return "version は latest でない空でない文字列";
  if (typeof spec !== "string" || spec.length === 0 || spec.startsWith("-")) return "spec は - で始まらない空でない文字列";
  if (spec.includes("{version}") || spec.endsWith("@latest")) return "spec は固定の版（{version} と @latest は不可）";
  return undefined;
}

/** config の update.spec の {version} を置き換える（server/utils/bantou/update.ts の buildSpec と同じ）。 */
export function fixedSpec(template, version) {
  return template.split("{version}").join(version);
}

/** config の update.spec（無い・不正なら既定）。 */
export function specTemplate(configPath) {
  try {
    const s = JSON.parse(readFileSync(configPath, "utf8"))?.update?.spec;
    if (typeof s === "string" && s.includes("{version}") && !s.startsWith("-")) return s;
  } catch {
    // 既定を使う
  }
  return DEFAULT_SPEC_TEMPLATE;
}

/** 記録を読む。無ければ undefined。読めない・壊れている時は投げる。 */
export function readAdopted(configPath) {
  const path = adoptedPath(configPath);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return undefined;
    throw new Error(`採用済みの版の記録を読めない: ${path} (${e.message})`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`採用済みの版の記録が壊れている: ${path} (${e.message})`);
  }
  if (!data || typeof data !== "object") throw new Error(`採用済みの版の記録が壊れている: ${path}`);
  const reason = invalidReason(data.spec, data.version);
  if (reason) throw new Error(`採用済みの版の記録が壊れている: ${path} (${reason})`);
  return { spec: data.spec, version: data.version, ...(typeof data.at === "string" ? { at: data.at } : {}) };
}

/** 記録を atomic に書く（rename）。 */
export function writeAdopted(configPath, { spec, version }) {
  const reason = invalidReason(spec, version);
  if (reason) throw new Error(`採用済みの版として記録できない: ${reason}`);
  const path = adoptedPath(configPath);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ spec, version, at: new Date().toISOString() }) + "\n");
  renameSync(tmp, path);
}

/** 採用済みの版を取得して、その版の `bantou --version` の答えを返す。 */
export function fetchVersion(spec, env = process.env) {
  const r = spawnSync("npx", ["-y", `--package=${spec}`, "--", "bantou", "--version"], { env, encoding: "utf8", timeout: FETCH_TIMEOUT_MS });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: `npx の exit code ${r.status}: ${String(r.stderr ?? "").trim().slice(-400)}` };
  return { ok: true, version: String(r.stdout ?? "").trim() };
}

/**
 * 起動入口が使う supervisor の起動コマンドを決める。
 * 記録が無い、または記録の版が自分（selfVersion）なら undefined（自分の bin で起動する）。
 * 記録の版が違えば、その版を取得して確かめ、npx の起動コマンドを返す。取得できない・版が合わない時は投げる。
 */
export function resolveSuperviseCommand({ configPath, selfVersion, fetch = fetchVersion, env = process.env }) {
  const rec = readAdopted(configPath);
  if (!rec || rec.version === selfVersion) return undefined;
  const got = fetch(rec.spec, env);
  if (!got.ok) throw new Error(`採用済みの版を取得できない: ${rec.spec}（${got.error}）。別の版では起動しない`);
  if (got.version !== rec.version) {
    throw new Error(`採用済みの版の記録（${rec.version}）と取得物の版（${got.version}）が合わない: ${rec.spec}。別の版では起動しない`);
  }
  return { spec: rec.spec, version: rec.version, cmd: "npx", args: ["-y", `--package=${rec.spec}`, "--", "bantou", "--supervise", "--config", configPath] };
}
