#!/usr/bin/env node
/**
 * 出来た成果物（npm の package の tgz・単体 binary・.app・更新用の tar・dir）に、JAI の SDK の物が入っていない事を調べる。入っていれば失敗（終了コード 1）。
 * release.sh・server の prepack の後・CI から呼ぶ。node の標準の module と tar だけで動く（repo の外でも）。
 * 使い方: node packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs [--sdk <dir>] [--no-sdk] <成果物の path>...
 * 2 段の検査:
 *   (1) 名前（常に）: jai-addon*.node・model-catalog.json・jai-sdk/ の dir・node_modules/@jai-tools/ の module・SDK の package 名の module の path。
 *   (2) 中身（手元に SDK が在る時だけ）: SDK の中から取った目印（file の SHA-256・addon の断片・dist の行・モデルの値）が成果物の中に在るか。
 *       SDK は --sdk <dir>、無ければ置き場（sdk.mjs の dataRoot: ${JAI_SDK_HOME（絶対 path の時）:-${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk}/<固定の版>/）。--no-sdk で段 2 を飛ばす。目印は公開 repo に書けないので、毎回 SDK から取る。
 * 加えて（tgz の package/package.json）: dependencies・optionalDependencies・peerDependencies に workspace: が在れば NG（devDependencies は許し、1 行出す）。名前の検査に認証情報（.npmrc・.env・.env.*・bantou-updater.key・credentials.enc・secret.key・*.pem・id_rsa*）を含む。
 * 注: packages/server の npm script `check:no-jai-sdk` は dir（bin・.output・protocol）だけを見て、tgz の package.json の `workspace:` は見ない。`workspace:` の門は release.sh の npm pack の後の tgz の検査が担う。
 * 出す物: 見つけた成果物の中の path と、どの目印の種類か（SHA-256 の一致・addon の断片・dist の行・モデルの値）。目印の値・SDK の中身は出さない。
 * 終了コード: 0 = 入っていない、1 = 入っている・検査できない、2 = 使い方の誤り。.dmg は開けないので、中の .app を渡す事（開けない物は失敗にする）。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dataRoot } from "./sdk.mjs";

const NAME_RULES = [
  [/(^|\/)jai-addon[^/]*\.node$/, "SDK の addon の file"],
  [/(^|\/)jai-addon\.(version|absent)$/, "SDK の版・印の file"],
  [/(^|\/)model-catalog\.json$/, "SDK のモデルの一覧"],
  [/(^|\/)jai-sdk(\/|$)/, "jai-sdk の dir"],
  [/(^|\/)node_modules\/@jai-tools(\/|$)/, "SDK の package の module"],
  [/(^|\/)\.jai-sdk(\/|$)/, "SDK の置き場"],
  [/(^|\/)\.jai-sdk\.sha256$/, "SDK の置き場の印"],
  // 認証情報の名前（成果物に入れない）
  [/(^|\/)\.npmrc$/, "認証情報: .npmrc"],
  [/(^|\/)\.env(\.(?!(example|sample|template)$)[^/]*)?$/, "認証情報: .env（.env.example・.env.sample・.env.template は除く）"],
  [/(^|\/)bantou-updater\.key$/, "認証情報: 更新の署名鍵"],
  [/(^|\/)credentials\.enc$/, "認証情報: credentials.enc"],
  [/(^|\/)secret\.key$/, "認証情報: secret.key"],
  [/(^|\/)id_rsa[^/]*$/, "認証情報: id_rsa*"],
  [/(^|\/)\.netrc$/, "認証情報: .netrc"],
  [/(^|\/)\.git-credentials$/, "認証情報: .git-credentials"],
  [/(^|\/)\.pypirc$/, "認証情報: .pypirc"],
  [/\.(p12|pfx|p8|keystore)$/, "認証情報: *.p12・*.pfx・*.p8・*.keystore"],
  [/(^|\/)id_ed25519[^/]*$/, "認証情報: id_ed25519*"],
  [/(^|\/)id_ecdsa[^/]*$/, "認証情報: id_ecdsa*"],
  // 依存の test 用の証明書・鍵は node_modules の下では見逃す（外の *.pem・*.key は NG）
  [/^(?!.*(^|\/)node_modules\/).*\.pem$/, "認証情報: *.pem（node_modules の下を除く）"],
  [/^(?!.*(^|\/)node_modules\/).*\.key$/, "認証情報: *.key（node_modules の下を除く）"],
];
/** tgz の package.json でこの欄に workspace: が在れば NG（devDependencies は許す）。 */
const WS_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];
/** binary の中の module の path（bun --compile は module の path を残す）。 */
const PATH_NEEDLES = ["node_modules/@jai-tools/agent-sdk/", "@jai-tools/agent-sdk/dist/"].map((s) => Buffer.from(s));

const sha = (b) => createHash("sha256").update(b).digest("hex");

function* walk(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isDirectory()) yield* walk(p);
    else yield p;
  }
}

/** SDK から目印を取る。 */
function fingerprints(sdkDir) {
  const hashes = new Map(); // sha256 -> 種類
  const needles = []; // {kind, buf}
  const files = [...walk(sdkDir)].filter((f) => !/\/node_modules\//.test(f));
  for (const f of files) {
    const b = readFileSync(f);
    if (b.length >= 64) hashes.set(sha(b), "SHA-256 の一致");
    if (/\.node$/.test(f) && b.length > 4096) for (const off of [0.25, 0.5, 0.75]) needles.push({ kind: "addon の断片", buf: b.subarray(Math.floor(b.length * off), Math.floor(b.length * off) + 64) });
    if (/\.(js|mjs|d\.ts)$/.test(f)) {
      const lines = b.toString("utf8").split("\n").map((l) => l.trim()).filter((l) => l.length >= 50 && l.length <= 200);
      const step = Math.max(1, Math.floor(lines.length / 40));
      for (let i = 0; i < lines.length && needles.length < 400; i += step) needles.push({ kind: "dist の行", buf: Buffer.from(lines[i]) });
    }
  }
  try {
    const c = JSON.parse(readFileSync(join(sdkDir, "model-catalog.json"), "utf8"));
    for (const m of c.models ?? []) for (const v of [m.value, m.id]) if (typeof v === "string" && v.length >= 10) needles.push({ kind: "モデルの値", buf: Buffer.from(v) });
  } catch { /* 無ければ飛ばす */ }
  return { hashes, needles };
}

function findSdk(explicit) {
  if (explicit) return existsSync(join(explicit, "package.json")) ? explicit : null;
  try {
    const lock = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sdk.lock.json"), "utf8"));
    const d = join(dataRoot(), lock.version);
    return existsSync(join(d, ".jai-sdk.sha256")) ? d : null;
  } catch {
    return null;
  }
}

const ARCHIVE = /\.(tgz|tar\.gz|tar)$/;

/** 成果物 1 つを調べる。見つけた物の一覧（{where, why}）と、開けなかった物。 */
function scan(root, fp, work) {
  const found = [], unopened = [], notes = [];
  const visit = (path, shown) => {
    const st = lstatSync(path);
    if (st.isDirectory()) {
      for (const n of readdirSync(path)) visit(join(path, n), `${shown}/${n}`);
      return;
    }
    if (st.isSymbolicLink()) return;
    for (const [re, why] of NAME_RULES) if (re.test(shown)) found.push({ where: shown, why: `名前: ${why}` });
    if (/\.dmg$/.test(shown)) { unopened.push(shown); return; }
    if (ARCHIVE.test(shown) || /\.(zip)$/.test(shown)) {
      const out = mkdtempSync(join(work, "x-"));
      try {
        if (/\.zip$/.test(shown)) execFileSync("unzip", ["-q", path, "-d", out], { stdio: "ignore" });
        else execFileSync("tar", ["-xf", path, "-C", out], { stdio: "ignore" });
        visit(out, `${shown}!`);
      } catch {
        unopened.push(shown);
      }
      return;
    }
    if (st.size === 0) return;
    const b = readFileSync(path);
    if (/\.tgz!\/package\/package\.json$/.test(shown)) {
      try {
        const pj = JSON.parse(b.toString("utf8"));
        for (const f of WS_FIELDS) for (const [k, v] of Object.entries(pj[f] ?? {})) if (typeof v === "string" && v.startsWith("workspace:")) found.push({ where: shown, why: `workspace: が残っている: ${f} の ${k}` });
        const dev = Object.entries(pj.devDependencies ?? {}).filter(([, v]) => typeof v === "string" && v.startsWith("workspace:")).map(([k]) => k);
        if (dev.length) notes.push(`${shown}: devDependencies に workspace: が在る（許す。利用者の install には効かない）: ${dev.join(", ")}`);
      } catch { found.push({ where: shown, why: "package.json を読めない" }); }
    }
    for (const n of PATH_NEEDLES) if (b.includes(n)) { found.push({ where: shown, why: "中身: SDK の package の module の path" }); break; }
    if (fp) {
      if (b.length >= 64 && fp.hashes.has(sha(b))) found.push({ where: shown, why: `中身: ${fp.hashes.get(sha(b))}` });
      const kinds = new Set(fp.needles.filter((n) => b.includes(n.buf)).map((n) => n.kind));
      for (const k of kinds) found.push({ where: shown, why: `中身: ${k}` });
    }
  };
  visit(root, basename(root));
  return { found, unopened, notes };
}

export function checkArtifacts(paths, { sdkDir = null } = {}) {
  const fp = sdkDir ? fingerprints(sdkDir) : null;
  const work = mkdtempSync(join(process.cwd(), ".check-no-jai-sdk-"));
  const all = { found: [], unopened: [], notes: [] };
  try {
    for (const p of paths) {
      const r = scan(p, fp, work);
      all.found.push(...r.found);
      all.unopened.push(...r.unopened);
      all.notes.push(...r.notes);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { ...all, contentChecked: fp !== null };
}

function main(argv) {
  let sdk, noSdk = false;
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sdk" && argv[i + 1]) sdk = argv[++i];
    else if (argv[i] === "--no-sdk") noSdk = true;
    else if (argv[i].startsWith("--")) { console.error("usage: node check-no-jai-sdk.mjs [--sdk <dir>|--no-sdk] <path>..."); return 2; }
    else paths.push(argv[i]);
  }
  if (paths.length === 0) { console.error("usage: node check-no-jai-sdk.mjs [--sdk <dir>|--no-sdk] <path>..."); return 2; }
  for (const p of paths) if (!existsSync(p)) { console.error(`check-no-jai-sdk: NG（成果物が無い: ${p}）`); return 1; }
  const sdkDir = noSdk ? null : findSdk(sdk);
  if (sdk && !sdkDir) { console.error("check-no-jai-sdk: NG（--sdk の dir に SDK が無い）"); return 1; }
  const r = checkArtifacts(paths, { sdkDir });
  for (const f of r.found) console.error(`check-no-jai-sdk: NG ${f.where}（${f.why}）`);
  for (const u of r.unopened) console.error(`check-no-jai-sdk: NG ${u}（開けないので調べられない。dmg は中の .app を渡す）`);
  if (r.found.length || r.unopened.length) return 1;
  for (const n of r.notes) console.log(`check-no-jai-sdk: 注 ${n}`);
  console.log(`check-no-jai-sdk: OK（${paths.length} 件。名前の検査 + ${r.contentChecked ? "中身の検査（手元の SDK の目印）" : "中身は SDK が手元に無いので名前・module の path だけ"}）`);
  return 0;
}

if (process.argv[1] && statSync(process.argv[1]) && fileURLToPath(import.meta.url) === (await import("node:fs")).realpathSync(process.argv[1])) process.exit(main(process.argv.slice(2)));
