/**
 * Linux 向けの固定版 center（単体バイナリ）を作る。macOS の配布（packages/desktop/scripts/build-sidecar.ts）とは別の入口で、そちらは変えない。
 * 使い方: bun scripts/build-linux.ts [--arch x64|arm64|all] [--outdir <dir>] [--baseline]
 *   --arch      既定 all（x64 と arm64）
 *   --outdir    既定 packages/center/dist-bin/linux（git 管理外）
 *   --baseline  x64 を AVX2 の無い CPU 向け（bun-linux-x64-baseline）で作る
 * 出力: bantou-center-<app の版>-linux-<arch>、SHA256SUMS、manifest.json
 * 版は build-sidecar.ts と同じ契約: packages/desktop/package.json の版を BANTOU_PAIR_APP_VERSION、
 * packages/server/package.json の版を BANTOU_PAIR_SERVER_VERSION として `bun build --compile --env=BANTOU_PAIR_*` で埋め込む。
 * 更新の公開鍵は packages/desktop/src-tauri/tauri.conf.json の plugins.updater.pubkey を BANTOU_PAIR_UPDATE_PUBKEY として同じ仕組みで埋め込む（docs/ops/update-contract.md 8.9）。
 * 手順と確かめ方: docs/ops/center-linux.md
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MANIFEST_NAME, type UpdateManifestFile } from "../src/update-manifest.js";

const centerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(centerDir, "..");
const repoDir = join(packagesDir, "..");

const ARCHES = ["x64", "arm64"] as const;
type Arch = (typeof ARCHES)[number];

function usage(): never {
  console.error("usage: build-linux.ts [--arch x64|arm64|all] [--outdir <dir>] [--baseline]");
  process.exit(2);
}

function versionOf(name: string): string {
  const pkg = JSON.parse(readFileSync(join(packagesDir, name, "package.json"), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error(`packages/${name}/package.json has no valid version: ${String(pkg.version)}`);
  }
  return pkg.version;
}

/**
 * 更新の manifest の署名を検証する公開鍵。単一の正本は packages/desktop/src-tauri/tauri.conf.json の plugins.updater.pubkey（docs/ops/update-contract.md 8.9）。
 * build の時にここから読んで埋め込む。写しを別の正本として持たない。
 */
function updatePubkeyOf(): string {
  const conf = JSON.parse(readFileSync(join(packagesDir, "desktop", "src-tauri", "tauri.conf.json"), "utf8")) as { plugins?: { updater?: { pubkey?: unknown } } };
  const pubkey = conf.plugins?.updater?.pubkey;
  if (typeof pubkey !== "string" || pubkey.length > 4096 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pubkey)) {
    throw new Error("packages/desktop/src-tauri/tauri.conf.json の plugins.updater.pubkey が base64 の 1 行ではない");
  }
  return pubkey;
}

const text = (cmd: string, args: string[], cwd: string): string => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

/**
 * 版が実際に埋め込まれた事を、出来た binary の中身で確かめる（binary は実行時に package.json を読めず、Linux の binary はこの Mac で動かせない）。
 * src/version.ts の `process.env.BANTOU_PAIR_APP_VERSION` が版の文字列に置き換わっている事、置き換わらない参照が残っていない事を見る。
 */
function assertEmbedded(file: string, version: string, pubkey: string): void {
  const buf = readFileSync(file);
  if (!buf.includes(Buffer.from(`opts.envValue : "${pubkey}"`))) {
    throw new Error(`${file}: 更新の公開鍵の埋め込みが見つからない（src/version.ts の参照か bun の出力の形が変わった）`);
  }
  if (buf.includes(Buffer.from("process.env.BANTOU_PAIR_UPDATE_PUBKEY"))) {
    throw new Error(`${file}: 置き換わっていない process.env.BANTOU_PAIR_UPDATE_PUBKEY が残っている`);
  }
  if (!buf.includes(Buffer.from(`opts.envValue : "${version}"`))) {
    throw new Error(`${file}: app の版 ${version} の埋め込みが見つからない（src/version.ts の参照か bun の出力の形が変わった）`);
  }
  if (buf.includes(Buffer.from("process.env.BANTOU_PAIR_APP_VERSION"))) {
    throw new Error(`${file}: 置き換わっていない process.env.BANTOU_PAIR_APP_VERSION が残っている`);
  }
}

function main() {
  let arches: Arch[] = [...ARCHES];
  let outdir = join(centerDir, "dist-bin", "linux");
  let baseline = false;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--baseline") {
      baseline = true;
      continue;
    }
    const m = /^(--arch|--outdir)(?:=(.*))?$/.exec(argv[i]!);
    const value = m ? (m[2] ?? argv[++i]) : undefined;
    if (!m || !value) usage();
    if (m[1] === "--outdir") outdir = resolve(value);
    else if (value === "all") arches = [...ARCHES];
    else if ((ARCHES as readonly string[]).includes(value)) arches = [value as Arch];
    else usage();
  }

  const version = versionOf("desktop");
  // manifest の version は X.Y.Z のみ（src/update-manifest.ts の読み手と同じ形）。suffix 付きの版では成果物を作らない。
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`packages/desktop/package.json の版 ${version} は X.Y.Z の形ではない（suffix 付きの版は正式な成果物にしない）`);
  const serverVersion = versionOf("server");
  const pubkey = updatePubkeyOf();
  const bunVersion = text("bun", ["--version"], centerDir);
  const commit = text("git", ["rev-parse", "HEAD"], repoDir);
  const dirty = text("git", ["status", "--porcelain"], repoDir) !== "";

  console.log("Building packages/protocol...");
  // protocol の build script は `tsc` だけ。tsc は center の devDependencies（typescript）から解決し、PATH に tsc が在るかに頼らない（protocol 側に node_modules/.bin/tsc が無い配置が在る）。
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  execFileSync("node", [tsc], { cwd: join(packagesDir, "protocol"), stdio: "inherit" });

  mkdirSync(outdir, { recursive: true });
  const files: (UpdateManifestFile & { bunTarget: string })[] = [];
  for (const arch of arches) {
    const bunTarget = arch === "x64" && baseline ? "bun-linux-x64-baseline" : `bun-linux-${arch}`;
    const name = `bantou-center-${version}-linux-${arch}`;
    const dest = join(outdir, name);
    console.log(`Building ${name} (${bunTarget}), app version ${version}, paired server version ${serverVersion}...`);
    // JAI の SDK は binary にも隣にも入れない（各 host の置き場から実行の時に読む）。
    execFileSync(
      "bun",
      ["build", "--compile", join(centerDir, "src", "cli.ts"), "--target", bunTarget, "--env=BANTOU_PAIR_*", "--outfile", dest],
      { cwd: centerDir, stdio: "inherit", env: { ...process.env, BANTOU_PAIR_SERVER_VERSION: serverVersion, BANTOU_PAIR_APP_VERSION: version, BANTOU_PAIR_UPDATE_PUBKEY: pubkey } },
    );
    chmodSync(dest, 0o755);
    assertEmbedded(dest, version, pubkey);
    const buf = readFileSync(dest);
    files.push({ os: "linux", arch, filename: name, sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length, bunTarget });
  }

  // `sha256sum -c SHA256SUMS` で読める形
  writeFileSync(join(outdir, "SHA256SUMS"), files.map((f) => `${f.sha256}  ${f.filename}\n`).join(""));
  writeFileSync(join(outdir, MANIFEST_NAME), `${JSON.stringify({ version, serverVersion, bunVersion, commit, dirty, files }, null, 2)}\n`);
  for (const f of files) console.log(`${f.sha256}  ${f.filename}`);
  console.log(`出力: ${outdir}（commit ${commit}${dirty ? "、commit していない変更あり" : ""}、bun ${bunVersion}）`);
}

main();
