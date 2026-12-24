#!/usr/bin/env node
/**
 * Codex の固定の model 一覧を、Codex CLI の model catalog の cache から作る（build の時の snapshot）。
 *
 *   take  : cache（既定 $CODEX_HOME/models_cache.json）を読み、models.snapshot.json を作る。
 *           既定の model は --default <slug> で渡す（cache に model の既定の印が無いため。推定しない）。
 *           取得の対象の account は --account <説明> で渡す（cache の identity の値は書き出さない）。
 *           --write が無ければ標準出力へ出すだけで、file は書かない。
 *   apply : models.snapshot.json から manifest.json と agent-bridge の models.json を書く。
 *   check : 上の 2 つの file が snapshot から作った物と同じかを見る（違えば exit 1）。
 *
 * 供給元が読めない・形が違う・知らない値が在る時は、理由を出して exit 1 にする。代わりの値は足さない。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cmd = args.shift();

function fail(msg) {
  console.error(`snapshot-models: ${msg}`);
  process.exit(1);
}
function opt(name) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) fail(`--${name} needs a value`);
  return v;
}
const flag = (name) => args.includes(`--${name}`);
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.trim() !== "" && v === v.trim();

const paths = {
  snapshot: resolve(opt("snapshot") ?? join(root, "models.snapshot.json")),
  manifest: resolve(opt("manifest") ?? join(root, "manifest.json")),
  pkg: resolve(opt("package") ?? join(root, "package.json")),
  bridge: resolve(opt("bridge-models") ?? join(root, "../../agent-bridge/src/plugins/codex/models.json")),
};

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    fail(`cannot read ${what}: ${path} (${e?.code ?? e?.message ?? e})`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${what} is not JSON: ${path} (${e?.message ?? e})`);
  }
}

/** cache の models の行を検査し、一覧に出す行（visibility が list）だけを priority の順で返す */
function listedRows(models) {
  if (!Array.isArray(models) || models.length === 0) fail("the cache has no models array");
  const rows = [];
  const slugs = new Set();
  for (const [i, m] of models.entries()) {
    if (!isObj(m)) fail(`models[${i}] is not an object`);
    if (!isStr(m.slug)) fail(`models[${i}].slug is not a non-empty string`);
    if (slugs.has(m.slug)) fail(`duplicate slug in the cache: ${m.slug}`);
    slugs.add(m.slug);
    if (m.visibility !== "list" && m.visibility !== "hide") {
      fail(`models[${i}] (${m.slug}) has an unknown visibility: ${JSON.stringify(m.visibility)}`);
    }
    if (m.visibility === "hide") continue;
    if (!isStr(m.display_name)) fail(`models[${i}] (${m.slug}) has no display_name`);
    if (typeof m.priority !== "number" || !Number.isFinite(m.priority)) fail(`models[${i}] (${m.slug}) has no numeric priority`);
    rows.push({ slug: m.slug, displayName: m.display_name, priority: m.priority });
  }
  if (rows.length === 0) fail("the cache has no model with visibility \"list\"");
  rows.sort((a, b) => a.priority - b.priority || (a.slug < b.slug ? -1 : 1));
  return rows;
}

function take() {
  const given = opt("source");
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const source = resolve(given ?? join(home, "models_cache.json"));
  const def = opt("default");
  const account = opt("account");
  if (def === undefined) fail("--default <slug> is required (the cache carries no default-model marker; this script does not guess one)");
  if (account === undefined) fail("--account <description> is required (which account the cache was fetched for)");
  if (!existsSync(source)) fail(`the model catalog cache is missing: ${source}. Run the Codex CLI once while signed in, or pass --source. No model list was generated.`);
  const data = readJson(source, "the model catalog cache");
  if (!isObj(data)) fail("the cache is not an object");
  for (const k of ["fetched_at", "client_version"]) if (!isStr(data[k])) fail(`the cache has no ${k}`);
  const models = listedRows(data.models);
  if (!models.some((m) => m.slug === def)) {
    fail(`--default ${def} is not a listed model in the cache (listed: ${models.map((m) => m.slug).join(", ")})`);
  }
  const snapshot = {
    schemaVersion: 1,
    source: {
      kind: "codex-cli-models-cache",
      file: given === undefined ? "$CODEX_HOME/models_cache.json" : basename(source),
      fetchedAt: data.fetched_at,
      clientVersion: data.client_version,
      etag: isStr(data.etag) ? data.etag : null,
      account,
    },
    filter: "visibility == \"list\"",
    defaultModel: def,
    defaultFrom: "--default",
    models,
  };
  derive(snapshot); // 作れない snapshot は書かない
  const text = `${JSON.stringify(snapshot, null, 2)}\n`;
  if (flag("write")) {
    writeFileSync(paths.snapshot, text);
    console.error(`snapshot-models: wrote ${paths.snapshot} (${models.length} models, default ${def})`);
  } else {
    process.stdout.write(text);
    console.error("snapshot-models: dry run (no file written; pass --write)");
  }
}

function readSnapshot() {
  const s = readJson(paths.snapshot, "the snapshot");
  if (!isObj(s) || s.schemaVersion !== 1) fail("the snapshot has an unknown schemaVersion");
  if (!isObj(s.source) || !isStr(s.source.fetchedAt) || !isStr(s.source.account)) fail("the snapshot has no source.fetchedAt / source.account");
  if (!Array.isArray(s.models) || s.models.length === 0) fail("the snapshot has no models");
  for (const [i, m] of s.models.entries()) {
    if (!isObj(m) || !isStr(m.slug) || !isStr(m.displayName)) fail(`snapshot models[${i}] needs slug and displayName`);
  }
  if (!isStr(s.defaultModel)) fail("the snapshot has no defaultModel");
  return s;
}

/** snapshot から manifest.json と agent-bridge の models.json の本文を作る（同じ入力なら同じ本文） */
function derive(snapshot) {
  const def = snapshot.models.find((m) => m.slug === snapshot.defaultModel);
  if (def === undefined) fail(`the snapshot defaultModel is not in its models: ${snapshot.defaultModel}`);
  const pkg = readJson(paths.pkg, "package.json");
  const prev = readJson(paths.manifest, "manifest.json");
  const entry = prev?.agents?.codex?.entry;
  if (!isStr(pkg?.version)) fail("package.json has no version");
  if (!isStr(entry)) fail("manifest.json has no agents.codex.entry");
  // key は表示名と slug の 2 つ（同じなら 1 つ）。value は slug。
  const keys = new Set();
  const models = [];
  for (const m of snapshot.models) {
    for (const key of m.displayName === m.slug ? [m.slug] : [m.displayName, m.slug]) {
      if (keys.has(key)) fail(`model key collides: ${key}`);
      keys.add(key);
      models.push({ key, value: m.slug });
    }
  }
  const manifest = { version: pkg.version, agents: { codex: { entry, models, defaultModel: def.displayName } } };
  const prevBridge = existsSync(paths.bridge) ? readJson(paths.bridge, "agent-bridge models.json") : {};
  if (prevBridge.schemaVersion !== 1) fail(`agent-bridge models.json has an unknown schemaVersion: ${JSON.stringify(prevBridge.schemaVersion)}`);
  const bridge = {
    schemaVersion: 1,
    recommendedModelId: def.slug,
    models: snapshot.models.map((m) => ({ id: m.slug, label: m.displayName, value: m.slug })),
  };
  return { manifest, manifestText: `${JSON.stringify(manifest, null, 2)}\n`, bridgeText: `${JSON.stringify(bridge, null, 2)}\n` };
}

async function validated(snapshot) {
  const out = derive(snapshot);
  const { validateAssetManifest } = await import(pathToFileURL(resolve(root, "vendor/kuroco-contract/dist/src/index.js")).href);
  const checked = validateAssetManifest(out.manifest);
  if (!checked.ok) fail(`the generated manifest fails validateAssetManifest: ${JSON.stringify(checked.issues)}`);
  return out;
}

async function apply() {
  const out = await validated(readSnapshot());
  writeFileSync(paths.manifest, out.manifestText);
  writeFileSync(paths.bridge, out.bridgeText);
  console.error(`snapshot-models: wrote ${paths.manifest} and ${paths.bridge}`);
}

async function check() {
  const out = await validated(readSnapshot());
  const stale = [];
  if (readFileSync(paths.manifest, "utf8") !== out.manifestText) stale.push(paths.manifest);
  if (readFileSync(paths.bridge, "utf8") !== out.bridgeText) stale.push(paths.bridge);
  if (stale.length > 0) fail(`not generated from the snapshot (run: node scripts/snapshot-models.mjs apply): ${stale.join(", ")}`);
  console.error("snapshot-models: check ok");
}

if (cmd === "take") take();
else if (cmd === "apply") await apply();
else if (cmd === "check") await check();
else fail("usage: snapshot-models.mjs take --default <slug> --account <description> [--source <file>] [--write] | apply | check");
