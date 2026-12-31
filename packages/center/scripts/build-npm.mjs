// 正式の Linux 成果物から npm の package 3 つ（入口 + arch 別 2 つ）の dir を作る（#273。設計: docs/design/center-npx-systemd.md 3.2・3.3）。
// 使い方: node scripts/build-npm.mjs --manifest <manifest.json> --bindir <成果物の dir> --outdir <出力の dir>
// binary は build し直さない。manifest の size と sha256 に合わない物、dirty の manifest は断る。publish はしない。
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const centerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAUNCHER = "bantou-center";
const ARCHES = ["x64", "arm64"];
const archPackage = (arch) => `${LAUNCHER}-linux-${arch}`;

function fail(m) {
  console.error(`build-npm: ${m}`);
  process.exit(1);
}

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const m = /^--(manifest|bindir|outdir)$/.exec(argv[i]);
  if (!m || argv[i + 1] === undefined) fail("usage: build-npm.mjs --manifest <manifest.json> --bindir <dir> --outdir <dir>");
  opts[m[1]] = resolve(argv[i + 1]);
}
for (const k of ["manifest", "bindir", "outdir"]) if (!opts[k]) fail(`--${k} is required`);

const manifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? "")) fail(`manifest.version is not x.y.z: ${manifest.version}`);
if (manifest.dirty !== false) fail("manifest.dirty is not false (not an official build)");
const version = manifest.version;

const entries = ARCHES.map((arch) => {
  const found = (manifest.files ?? []).filter((f) => f.os === "linux" && f.arch === arch);
  if (found.length !== 1) fail(`manifest has ${found.length} entries for linux/${arch} (need 1)`);
  return found[0];
});

// 先に全部を照合する（1 つでも合わなければ何も書かない）
for (const e of entries) {
  const src = join(opts.bindir, e.filename);
  if (!existsSync(src)) fail(`missing ${src}`);
  const size = statSync(src).size;
  if (size !== e.size) fail(`size mismatch for ${e.filename}: manifest ${e.size}, file ${size}`);
  const sha = createHash("sha256").update(readFileSync(src)).digest("hex");
  if (sha !== e.sha256) fail(`sha256 mismatch for ${e.filename}: manifest ${e.sha256}, file ${sha}`);
}
for (const name of [LAUNCHER, ...ARCHES.map(archPackage)]) {
  if (existsSync(join(opts.outdir, name))) fail(`${join(opts.outdir, name)} already exists`);
}

const common = { version, license: "MIT", repository: { type: "git", url: "git+https://github.com/unagents/bantou.git" } };
const licenseFile = join(centerDir, "..", "..", "LICENSE");
if (!existsSync(licenseFile)) fail(`missing ${licenseFile}`);
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

for (const e of entries) {
  const dir = join(opts.outdir, archPackage(e.arch));
  mkdirSync(join(dir, "bin"), { recursive: true });
  const dest = join(dir, "bin", "bantou-center");
  copyFileSync(join(opts.bindir, e.filename), dest);
  chmodSync(dest, 0o755);
  copyFileSync(licenseFile, join(dir, "LICENSE"));
  writeJson(join(dir, "package.json"), {
    name: archPackage(e.arch),
    ...common,
    description: `bantou center binary for linux/${e.arch} (used by the bantou-center launcher)`,
    os: ["linux"],
    cpu: [e.arch],
    files: ["bin"],
    bantouCenter: { filename: e.filename, sha256: e.sha256, size: e.size, appVersion: version, commit: manifest.commit ?? null },
  });
}

const dir = join(opts.outdir, LAUNCHER);
mkdirSync(dir, { recursive: true });
cpSync(join(centerDir, "npm", "launcher", "bin"), join(dir, "bin"), { recursive: true });
cpSync(join(centerDir, "npm", "launcher", "lib"), join(dir, "lib"), { recursive: true });
chmodSync(join(dir, "bin", "bantou-center.mjs"), 0o755);
copyFileSync(licenseFile, join(dir, "LICENSE"));
writeJson(join(dir, "package.json"), {
  name: LAUNCHER,
  ...common,
  description: "bantou center launcher for Linux (runs the official binary for the host CPU)",
  type: "module",
  bin: { [LAUNCHER]: "bin/bantou-center.mjs" },
  files: ["bin", "lib"],
  engines: { node: ">=22" },
  optionalDependencies: Object.fromEntries(ARCHES.map((a) => [archPackage(a), version])),
});

console.log(JSON.stringify({ version, outdir: opts.outdir, packages: [LAUNCHER, ...ARCHES.map(archPackage)] }));
