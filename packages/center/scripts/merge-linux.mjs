// 個別に build した Linux の x64 と arm64 を、1 つの配布用の dir（binary 2 件、SHA256SUMS、manifest.json）にまとめる（#276）。build と署名はしない。
// 使い方: node scripts/merge-linux.mjs --sha <build した commit> --x64 <dir> --arm64 <dir> --outdir <まだ無い dir>
// 2 つが同じ版・commit・server の版・bun の版で、hash と更新の公開鍵が合う時だけ作る。1 つでも合わなければ何も残さない。
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkArtifact, MANIFEST_NAME, parseUpdateManifest } from "../src/update-manifest.ts";

const USAGE = "usage: merge-linux.mjs --sha <commit> --x64 <dir> --arm64 <dir> --outdir <dir>";
const CONF = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "desktop", "src-tauri", "tauri.conf.json");

function fail(message) {
  console.error(`merge-linux: ${message}`);
  process.exit(1);
}

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const m = /^--(sha|x64|arm64|outdir)$/.exec(argv[i]);
  if (!m || !argv[i + 1]) fail(USAGE);
  opts[m[1]] = argv[i + 1];
}
for (const k of ["sha", "x64", "arm64", "outdir"]) if (!opts[k]) fail(USAGE);
const outdir = resolve(opts.outdir);
if (existsSync(outdir)) fail(`${outdir} が既に在る。上書きしない`);

// 公開鍵の正本は tauri.conf.json の 1 か所（docs/ops/update-contract.md 8.9）
const pubkey = JSON.parse(readFileSync(CONF, "utf8")).plugins.updater.pubkey;

const parts = ["x64", "arm64"].map((arch) => {
  const dir = resolve(opts[arch]);
  try {
    const text = readFileSync(join(dir, MANIFEST_NAME), "utf8");
    const { version, commit, files } = parseUpdateManifest(text);
    const raw = JSON.parse(text);
    const name = `bantou-center-${version}-linux-${arch}`;
    if (files.length !== 1 || files[0].os !== "linux" || files[0].arch !== arch || files[0].filename !== name) throw new Error(`${name} だけの manifest でない`);
    if (commit !== opts.sha) throw new Error(`commit が ${opts.sha} でない: ${commit}`);
    if (raw.dirty !== false) throw new Error("dirty が false でない");
    const body = readFileSync(join(dir, name));
    checkArtifact(files[0], { size: body.length, sha256: createHash("sha256").update(body).digest("hex") });
    // build-linux.ts の assertEmbedded と同じ見方
    if (!body.includes(Buffer.from(`opts.envValue : "${pubkey}"`))) throw new Error(`${name} に正式の更新の公開鍵が入っていない`);
    return { raw, source: join(dir, name) };
  } catch (e) {
    return fail(`${arch}（${dir}）: ${e.message}`);
  }
});

const [x64, arm64] = parts.map((p) => p.raw);
for (const key of ["version", "serverVersion", "bunVersion"]) {
  if (typeof x64[key] !== "string" || x64[key] !== arm64[key]) fail(`2 つの ${key} が違う: x64 ${x64[key]}、arm64 ${arm64[key]}`);
}

mkdirSync(dirname(outdir), { recursive: true });
const work = mkdtempSync(`${outdir}.tmp-`);
try {
  const { version, serverVersion, bunVersion, commit } = x64;
  const files = [...x64.files, ...arm64.files];
  files.forEach((f, i) => copyFileSync(parts[i].source, join(work, f.filename), constants.COPYFILE_FICLONE));
  // 形は build-linux.ts が 2 arch をまとめて作る時と同じ
  writeFileSync(join(work, "SHA256SUMS"), files.map((f) => `${f.sha256}  ${f.filename}\n`).join(""));
  writeFileSync(join(work, MANIFEST_NAME), `${JSON.stringify({ version, serverVersion, bunVersion, commit, dirty: false, files }, null, 2)}\n`);
  renameSync(work, outdir);
  console.log(`出力: ${outdir}（${version}、commit ${commit}）`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
