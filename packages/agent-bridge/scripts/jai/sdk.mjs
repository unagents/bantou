#!/usr/bin/env node
/**
 * JAI の SDK（非公開）を、各 host の置き場へ置く。公開の成果物には入れない。Center も Server も、ここへ置いた SDK を実行の時に読む。
 * 置き場: ${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/（700）。中: SDK の package の中身、node_modules/zod（peer）、
 *   jai-sdk.record.json（版・SHA-256・時刻）、models.json（SDK の model-catalog.json を検証した物）、.jai-sdk.sha256（完了の印。最後に書く）。
 * 版・SHA-256・zod の固定は、この file の隣の sdk.lock.json（この 2 file だけで動く。repo の無い host でもよい）。
 *
 * 使い方: node sdk.mjs [place] [--tgz <file>] [--dest <dir>] [--prune]   置く（置いてあれば何もしない）
 *         node sdk.mjs check [--tgz <file>]                                置かずに、置いてある・置けるかだけを見る（--check も同じ）
 *   place（既定）  : 認証つきの Release から `gh` で取る。--tgz <file>（env JAI_SDK_TGZ）なら手元の tgz から。元の file は変えない
 *   --dest <dir>   : 置き場の親 dir を替える（既定は上。env JAI_SDK_HOME でも指せる）
 *   --prune        : 置いた後に、他の版を消す（既定は前の版を残す。消すのは明示の時だけ）
 *   --lock <file>  : 固定 file を替える（test 用）
 * 終了コード: 0 = 置いてある・置ける、1 = 置けない、2 = 使い方の誤り
 * 使うのは node の標準の module と `tar`、取る時の `gh` だけ。token は gh に任せ、ここでは読まない・引数・log・error に出さない。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** repo の中で流した時の repo root（2 file だけの host では使わない dir。在っても zod の版が合わなければ registry から取る）。 */
const REPO = join(HERE, "..", "..", "..", "..");
export const LOCK_FILE = join(HERE, "sdk.lock.json");
/** 完了の印（SHA-256 の 1 行）。展開と検証が全部済んでから書く。 */
export const STAMP = ".jai-sdk.sha256";
export const RECORD = "jai-sdk.record.json";
const REGISTRY = "https://registry.npmjs.org";

export function dataRoot(env = process.env) {
  if (env.JAI_SDK_HOME && env.JAI_SDK_HOME.startsWith("/")) return env.JAI_SDK_HOME;
  const xdg = env.XDG_DATA_HOME && env.XDG_DATA_HOME.startsWith("/") ? env.XDG_DATA_HOME : join(homedir(), ".local", "share");
  return join(xdg, "bantou", "jai-sdk");
}

export function readLock(file = LOCK_FILE) {
  const v = JSON.parse(readFileSync(file, "utf8"));
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v?.version ?? "") || !/^[0-9a-f]{64}$/.test(v?.sha256 ?? "") || !/^@[\w.-]+\/[\w.-]+$/.test(v?.package ?? "")) {
    throw new Error(`固定 file の形が違う: ${basename(file)}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(v?.zod?.version ?? "") || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(v?.zod?.integrity ?? "")) throw new Error(`固定 file の zod の形が違う: ${basename(file)}`);
  if (v.tag !== undefined && v.tag !== `v${v.version}` && v.tag !== `sdk-v${v.version}`) throw new Error(`固定 file の tag の形が違う: ${basename(file)}`);
  return { package: v.package, version: v.version, sha256: v.sha256, ...(v.tag !== undefined ? { tag: v.tag } : {}), zod: { version: v.zod.version, integrity: v.zod.integrity } };
}

export const SOURCE_ENV = "BANTOU_JAI_SDK_REPO";
export const sourceFile = (env = process.env) => {
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.startsWith("/") ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(xdg, "bantou", "jai-sdk-source");
};
/** 取得元（owner/name）。公開 repo には書かない。env、無ければ手元の設定 file（1 行）。値は error・log に出さない。 */
export function readSource(env = process.env) {
  let v = (env[SOURCE_ENV] ?? "").trim();
  if (!v) { try { v = readFileSync(sourceFile(env), "utf8").split("\n")[0].trim(); } catch { /* 無い */ } }
  if (!v) throw new Error(`SDK の取得元が未設定: 環境変数 ${SOURCE_ENV}（owner/name）か、設定 file ${sourceFile(env)}（1 行、owner/name）に書く。--tgz なら不要`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(v)) throw new Error(`SDK の取得元の形が違う（owner/name にする）。値は表示しない`);
  return v;
}

/** Release の tag と資産の名前（npm pack の名前の付け方）。tag は固定 file に書いた値、無ければ v<version>。 */
export const releaseOf = (lock) => ({ tag: lock.tag ?? `v${lock.version}`, asset: `${lock.package.slice(1).replace("/", "-")}-${lock.version}.tgz` });
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** 置き場の状態。完了の印・版・入口がそろって ok。 */
export function placeState(lock, root) {
  const dir = join(root, lock.version);
  if (!existsSync(dir)) {
    let others = [];
    try { others = readdirSync(root).filter((n) => /^\d+\.\d+\.\d+/.test(n)); } catch { /* 無い */ }
    return others.length ? { kind: "wrong-version", found: others } : { kind: "missing" };
  }
  try {
    const stamp = readFileSync(join(dir, STAMP), "utf8").trim();
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (stamp === lock.sha256 && pkg.version === lock.version && existsSync(join(dir, "dist", "index.js")) && existsSync(join(dir, "models.json"))) return { kind: "ok", dir };
  } catch { /* 下 */ }
  return { kind: "broken" };
}

/** gh を流す。失敗の理由は stderr の 1 行目だけ。GH_DEBUG は header を出すので切る。 */
function gh(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_DEBUG: "", GH_PROMPT_DISABLED: "1" } });
  } catch (e) {
    if (e?.code === "ENOENT") throw new Error("gh が PATH に無い");
    throw new Error(String(e?.stderr ?? "").trim().split("\n")[0].replace(/(gh[opsu]_|github_pat_)\w+/g, "***") || "gh が失敗した");
  }
}

/** 置かずに、置いてある・置ける状態かを見る。 */
export function checkJaiSdk({ lock = readLock(), root = dataRoot(), tgz } = {}) {
  const s = placeState(lock, root);
  if (s.kind === "ok") return { ok: true, detail: `${lock.version} を置いてある` };
  if (tgz) {
    if (!existsSync(tgz)) return { ok: false, detail: "指した tgz が無い" };
    return sha256(tgz) === lock.sha256 ? { ok: true, detail: `指した tgz の SHA-256 が ${lock.version} の固定の値と合う（置き場は未）` } : { ok: false, detail: "指した tgz の SHA-256 が固定の値と違う" };
  }
  const { tag, asset } = releaseOf(lock);
  let repo;
  try { repo = readSource(); } catch (e) { return { ok: false, detail: e.message }; }
  try {
    const assets = JSON.parse(gh(["release", "view", tag, "-R", repo, "--json", "assets"])).assets ?? [];
    const found = assets.find((a) => a.name === asset);
    if (!found) return { ok: false, detail: `Release ${tag} に ${asset} が無い` };
    if (found.digest && found.digest !== `sha256:${lock.sha256}`) return { ok: false, detail: `Release ${tag} の ${asset} の SHA-256 が固定の値と違う` };
    return { ok: true, detail: `gh で Release ${tag} の ${asset} を読める（置き場は未）` };
  } catch (e) {
    return { ok: false, detail: `gh で Release ${tag} を読めない（${e.message.split(repo).join("***")}）` };
  }
}

// --- モデルの一覧（packages/agent-bridge の src/runtime の validateCatalog / catalogEntryProblem と同じ決まり。この script は単独で動くので写しを持つ。test が両者を照らす） ---
const MODEL_MAX = 200;
const MODEL_RE = /^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$/;
const LABEL_MAX = 100;
// eslint-disable-next-line no-control-regex
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]");
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
function entryProblem(id, label, value) {
  if (typeof id !== "string" || !id.trim()) return "id required";
  if (id !== id.trim() || id.length > MODEL_MAX || !MODEL_RE.test(id)) return "id has invalid characters, surrounding spaces or is too long";
  if (typeof label !== "string" || !label.trim()) return "label required";
  if (label !== label.trim() || label.length > LABEL_MAX || CONTROL.test(label)) return "label has control characters, surrounding spaces or is too long";
  if (typeof value !== "string" || !value.trim()) return "value required";
  if (value !== value.trim() || value.length > MODEL_MAX || !MODEL_RE.test(value)) return "value has invalid characters, surrounding spaces or is too long";
  return null;
}
/** model-catalog.json を検証して {schemaVersion:1,recommendedModelId,models:[{id,label,value}]} にする。値は error に出さない（件数・理由だけ）。 */
export function validateCatalog(c) {
  const bad = (m) => { throw new Error(`model-catalog.json が決まりに合わない: ${m}`); };
  if (!isObj(c)) bad("object でない");
  if (own(c, "schemaVersion") !== 1) bad("schemaVersion が 1 でない");
  const models = own(c, "models");
  if (!Array.isArray(models)) bad("models が配列でない");
  const ids = new Set(), values = new Set(), copy = [];
  models.forEach((m, i) => {
    if (!isObj(m)) bad(`models[${i}] が object でない`);
    const id = own(m, "id"), label = own(m, "label"), value = own(m, "value");
    const why = entryProblem(id, label, value);
    if (why) bad(`models[${i}]: ${why}`);
    if (ids.has(id)) bad(`models[${i}] の id が重なる`);
    if (values.has(value)) bad(`models[${i}] の value が重なる`);
    ids.add(id); values.add(value);
    copy.push({ id, label, value });
  });
  const rec = own(c, "recommendedModelId");
  if (typeof rec !== "string" || !ids.has(rec)) bad("recommendedModelId が models に無い");
  return { schemaVersion: 1, recommendedModelId: rec, models: copy };
}

const tarX = (file, out, strip) => execFileSync("tar", ["-xzf", file, "-C", out, ...(strip ? ["--strip-components", "1"] : [])], { stdio: ["ignore", "ignore", "pipe"] });

/** 展開した物の中に symlink（や特殊 file）が在れば断る。展開の後に lstat で全部を見る（置き場の外を指す link を持ち込ませない）。 */
export function assertNoSymlinks(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(`tgz に symlink が在る（断る）: ${name}`);
    if (st.isDirectory()) assertNoSymlinks(p);
    else if (!st.isFile()) throw new Error(`tgz に通常でない file が在る（断る）: ${name}`);
  }
}

/** peer の zod を node_modules/zod へ。repo の node_modules に固定の版が在ればそれを写し、無ければ registry から版と integrity を固定して取る。 */
async function placeZod(lock, out, tmp) {
  const target = join(out, "node_modules", "zod");
  mkdirSync(join(out, "node_modules"), { recursive: true });
  for (const base of [join(REPO, "node_modules", "zod"), join(REPO, "packages", "center", "node_modules", "zod")]) {
    try {
      if (JSON.parse(readFileSync(join(base, "package.json"), "utf8")).version === lock.zod.version) {
        cpSync(base, target, { recursive: true, dereference: true });
        return "repo";
      }
    } catch { /* 次 */ }
  }
  const res = await fetch(`${REGISTRY}/zod/-/zod-${lock.zod.version}.tgz`, { redirect: "follow" });
  if (!res.ok) throw new Error(`zod ${lock.zod.version} を registry から取れない（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (`sha512-${createHash("sha512").update(buf).digest("base64")}` !== lock.zod.integrity) throw new Error("zod の integrity が固定の値と違う（取った物は捨てた）");
  const f = join(tmp, "zod.tgz");
  writeFileSync(f, buf);
  mkdirSync(target, { recursive: true });
  tarX(f, target, true);
  assertNoSymlinks(target);
  return "registry";
}

/** 二重起動の防止（置き場の親 dir の .lock。10 分より古ければ残骸として取り直す）。 */
function acquire(base) {
  const lockDir = join(base, ".lock");
  for (let i = 0; i < 2; i++) {
    try {
      mkdirSync(lockDir, { mode: 0o700 });
      writeFileSync(join(lockDir, "pid"), String(process.pid));
      return () => rmSync(lockDir, { recursive: true, force: true });
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      if (Date.now() - statSync(lockDir).mtimeMs > 10 * 60 * 1000) rmSync(lockDir, { recursive: true, force: true });
      else throw new Error("別の process が置いている最中（終わるのを待って、もう一度流してください）");
    }
  }
  throw new Error("置き場の lock を取れない");
}

/** 固定した版を置く。照合に落ちたら、取った物を消して投げる（手元の tgz は消さない）。 */
export async function placeJaiSdk({ lock = readLock(), root = dataRoot(), tgz, prune = false, log = console.log } = {}) {
  const dest = join(root, lock.version);
  if (placeState(lock, root).kind === "ok") {
    log(`jai-sdk: OK（${lock.version} は置いてある）`);
    if (prune) pruneOthers(root, lock.version, log);
    return dest;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error("置き場が dir でない");
  chmodSync(root, 0o700);
  const release = acquire(root);
  const tmp = mkdtempSync(join(root, ".tmp-"));
  try {
    if (placeState(lock, root).kind === "ok") return dest; // 待っている間に別の process が置いた
    const { tag, asset } = releaseOf(lock);
    const file = join(tmp, asset);
    if (tgz) copyFileSync(tgz, file);
    else {
      const repo = readSource();
      try { gh(["release", "download", tag, "-R", repo, "-p", asset, "-D", tmp]); } catch (e) { throw new Error(String(e.message).split(repo).join("***")); }
    }
    const got = sha256(file);
    if (got !== lock.sha256) throw new Error(`SHA-256 が固定の値と違う（取った物は消した）: ${got}`);
    const out = join(tmp, "out");
    mkdirSync(out, { mode: 0o700 });
    tarX(file, out, true);
    assertNoSymlinks(out);
    const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
    if (pkg.name !== lock.package || pkg.version !== lock.version) throw new Error("tgz の package の名前か版が、固定 file と違う");
    if (!existsSync(join(out, "dist", "index.js"))) throw new Error("tgz に dist/index.js が無い");
    if (!existsSync(join(out, "model-catalog.json"))) throw new Error("tgz に model-catalog.json が無い");
    const catalog = validateCatalog(JSON.parse(readFileSync(join(out, "model-catalog.json"), "utf8")));
    writeFileSync(join(out, "models.json"), JSON.stringify(catalog, null, 2) + "\n");
    const zodFrom = await placeZod(lock, out, tmp);
    writeFileSync(join(out, RECORD), JSON.stringify({ package: lock.package, version: lock.version, sha256: lock.sha256, zod: lock.zod.version, placedAt: new Date().toISOString() }, null, 2) + "\n");
    writeFileSync(join(out, STAMP), `${lock.sha256}\n`); // 最後
    chmodSync(out, 0o700);
    rmSync(dest, { recursive: true, force: true });
    renameSync(out, dest);
    log(`jai-sdk: OK（${lock.version} を置いた。zod は ${zodFrom} から。models ${catalog.models.length} 件）`);
    if (prune) pruneOthers(root, lock.version, log);
    return dest;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    release();
  }
}

/** 明示の時だけ、他の版を消す。 */
function pruneOthers(root, keep, log) {
  for (const n of readdirSync(root)) {
    if (n !== keep && /^\d+\.\d+\.\d+/.test(n)) {
      rmSync(join(root, n), { recursive: true, force: true });
      log(`jai-sdk: 前の版 ${n} を消した（--prune）`);
    }
  }
}

async function main(argv) {
  let tgz = process.env.JAI_SDK_TGZ || undefined, check = false, prune = false, lockFile = LOCK_FILE, dest;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "check" || a === "--check") check = true;
    else if (a === "place") check = false;
    else if (a === "--prune") prune = true;
    else if (a === "--tgz" && argv[i + 1]) tgz = argv[++i];
    else if (a === "--dest" && argv[i + 1]) dest = argv[++i];
    else if (a === "--lock" && argv[i + 1]) lockFile = argv[++i];
    else {
      console.error("usage: node sdk.mjs [place|check] [--tgz <file>] [--dest <dir>] [--prune]");
      return 2;
    }
  }
  if (dest && !dest.startsWith("/")) dest = join(process.cwd(), dest);
  process.umask(0o077);
  try {
    const lock = readLock(lockFile);
    const root = dest ?? dataRoot();
    if (!check) {
      await placeJaiSdk({ lock, root, tgz, prune });
      return 0;
    }
    const r = checkJaiSdk({ lock, root, tgz });
    (r.ok ? console.log : console.error)(`jai-sdk: ${r.ok ? "OK" : "NG"}（${r.detail}）`);
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error(`jai-sdk: NG（${e instanceof Error ? e.message : String(e)}）`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(await main(process.argv.slice(2)));
