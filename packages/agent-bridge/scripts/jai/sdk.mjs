#!/usr/bin/env node
/**
 * JAI の SDK（非公開）を、認証つきの GitHub Release から repo root の `.jai-sdk/<版>/`（gitignore 済み、700）へ置く。
 * SDK は公開の依存（package.json・bun.lock）に書かない。版と SHA-256 は sdk.lock.json に固定し、照合に通った物だけを展開する。
 * 使い方: node packages/agent-bridge/scripts/jai/sdk.mjs [--tgz <file>] [--zod <dir>] [--check]
 *   （無し）       : 置いてあれば何もしない。無ければ `gh release download` で取って置く（gh の認証がその Release を読める事）
 *   --tgz <file>   : 手元の tgz から置く（env JAI_SDK_TGZ でも指せる。引数が勝つ）。元の file は変えない
 *   --zod <dir>    : SDK の peer の zod の dir（既定は repo root からの探索）
 *   --check        : 置かずに、置ける状態かだけを見る（release-preflight.sh が使う）
 * 終了コード: 0 = 置いてある・置ける、1 = 置けない、2 = 使い方の誤り
 * node の標準の module と、`tar`・`gh` の command だけを使う。token は gh に任せ、ここでは読まない・出さない。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** repo root（`.jai-sdk/` の置き場）。 */
export const ROOT = join(HERE, "..", "..", "..", "..");
export const LOCK_FILE = join(HERE, "sdk.lock.json");
/** 置いた物が、どの tgz から来たかの印（SHA-256）。展開が終わってから書く。 */
export const STAMP = ".jai-sdk.sha256";

export function readLock(file = LOCK_FILE) {
  const v = JSON.parse(readFileSync(file, "utf8"));
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v?.version ?? "") || !/^[0-9a-f]{64}$/.test(v?.sha256 ?? "") || !/^@[\w.-]+\/[\w.-]+$/.test(v?.package ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(v?.repo ?? "")) {
    throw new Error(`固定 file の形が違う: ${basename(file)}`);
  }
  return { package: v.package, version: v.version, sha256: v.sha256, repo: v.repo };
}

/** Release の tag と資産の名前（npm pack の名前の付け方）。 */
export const releaseOf = (lock) => ({ tag: `v${lock.version}`, asset: `${lock.package.slice(1).replace("/", "-")}-${lock.version}.tgz` });

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** 固定した版が、欠けずに置いてあるか。 */
export function isPlaced(lock, root = ROOT) {
  const dir = join(root, ".jai-sdk", lock.version);
  try {
    return readFileSync(join(dir, STAMP), "utf8").trim() === lock.sha256 && existsSync(join(dir, "dist", "index.js")) && existsSync(join(dir, "package.json"));
  } catch {
    return false;
  }
}

/** SDK が peer に持つ zod の場所。host が渡さない時は、repo root から探す（packages/center → 他の packages → root の順。どれも無ければ center の下の場所）。 */
export function findZod(root = ROOT) {
  const dirs = [join(root, "packages", "center"), ...(existsSync(join(root, "packages")) ? readdirSync(join(root, "packages")).sort().map((d) => join(root, "packages", d)) : []), root];
  return dirs.map((d) => join(d, "node_modules", "zod")).find((z) => existsSync(z)) ?? join(root, "packages", "center", "node_modules", "zod");
}

/** gh を流す。失敗の理由は stderr の 1 行目だけを返す。GH_DEBUG は header を出すので切る。 */
function gh(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_DEBUG: "", GH_PROMPT_DISABLED: "1" } });
  } catch (e) {
    if (e?.code === "ENOENT") throw new Error("gh が PATH に無い");
    throw new Error(String(e?.stderr ?? "").trim().split("\n")[0] || "gh が失敗した");
  }
}

/** 置かずに、置ける状態かを見る。 */
export function checkJaiSdk({ lock = readLock(), root = ROOT, tgz } = {}) {
  const { tag, asset } = releaseOf(lock);
  if (isPlaced(lock, root)) return { ok: true, detail: `${lock.version} を置いてある` };
  if (tgz) {
    if (!existsSync(tgz)) return { ok: false, detail: "指した tgz が無い" };
    return sha256(tgz) === lock.sha256 ? { ok: true, detail: `指した tgz の SHA-256 が ${lock.version} の固定の値と合う` } : { ok: false, detail: "指した tgz の SHA-256 が固定の値と違う" };
  }
  try {
    const assets = JSON.parse(gh(["release", "view", tag, "-R", lock.repo, "--json", "assets"])).assets ?? [];
    const found = assets.find((a) => a.name === asset);
    if (!found) return { ok: false, detail: `Release ${tag} に ${asset} が無い` };
    if (found.digest && found.digest !== `sha256:${lock.sha256}`) return { ok: false, detail: `Release ${tag} の ${asset} の SHA-256 が固定の値と違う` };
    return { ok: true, detail: `gh で Release ${tag} の ${asset} を読める` };
  } catch (e) {
    return { ok: false, detail: `gh で Release ${tag} を読めない（${e.message}）` };
  }
}

/** 固定した版を置く。照合に落ちたら、取った物を消して投げる（手元の tgz は消さない）。 */
export function placeJaiSdk({ lock = readLock(), root = ROOT, tgz, zodDir = findZod(root), log = console.log } = {}) {
  const base = join(root, ".jai-sdk");
  const dest = join(base, lock.version);
  if (isPlaced(lock, root)) {
    log(`jai-sdk: OK（${lock.version} は置いてある）`);
    return dest;
  }
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!lstatSync(base).isDirectory()) throw new Error(".jai-sdk が dir でない");
  chmodSync(base, 0o700);
  const tmp = mkdtempSync(join(base, ".tmp-"));
  try {
    const { tag, asset } = releaseOf(lock);
    const file = join(tmp, asset);
    if (tgz) copyFileSync(tgz, file);
    else gh(["release", "download", tag, "-R", lock.repo, "-p", asset, "-D", tmp]);
    const got = sha256(file);
    if (got !== lock.sha256) throw new Error(`SHA-256 が固定の値と違う（取った物は消した）: ${got}`);
    const out = join(tmp, "out");
    mkdirSync(out, { mode: 0o700 });
    execFileSync("tar", ["-xzf", file, "-C", out, "--strip-components", "1"], { stdio: ["ignore", "ignore", "pipe"] });
    const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
    if (pkg.name !== lock.package || pkg.version !== lock.version) throw new Error("tgz の package の名前か版が、固定 file と違う");
    if (!existsSync(join(out, "dist", "index.js"))) throw new Error("tgz に dist/index.js が無い");
    // SDK は zod を peer に持つ。ここは node_modules の外なので、center の zod を見せる（bun install の前に置いた時は、install の後に届く）
    mkdirSync(join(out, "node_modules"), { recursive: true });
    symlinkSync(relative(join(dest, "node_modules"), zodDir), join(out, "node_modules", "zod"));
    writeFileSync(join(out, STAMP), `${lock.sha256}\n`);
    rmSync(dest, { recursive: true, force: true });
    renameSync(out, dest);
    log(`jai-sdk: OK（${lock.version} を .jai-sdk/${lock.version}/ へ置いた）`);
    return dest;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv) {
  let tgz = process.env.JAI_SDK_TGZ || undefined;
  let check = false;
  let zodDir;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") check = true;
    else if (argv[i] === "--tgz" && argv[i + 1]) tgz = argv[++i];
    else if (argv[i] === "--zod" && argv[i + 1]) zodDir = resolve(argv[++i]);
    else {
      console.error("usage: node packages/agent-bridge/scripts/jai/sdk.mjs [--tgz <file>] [--zod <dir>] [--check]");
      return 2;
    }
  }
  process.umask(0o077);
  try {
    if (!check) {
      placeJaiSdk({ tgz, ...(zodDir && { zodDir }) });
      return 0;
    }
    const r = checkJaiSdk({ tgz });
    (r.ok ? console.log : console.error)(`jai-sdk: ${r.ok ? "OK" : "NG"}（${r.detail}）`);
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error(`jai-sdk: NG（${e instanceof Error ? e.message : String(e)}）`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)));
