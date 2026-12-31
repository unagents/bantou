// Linux の center の npm package 3 つ（#273 の build-npm.mjs の出力）を出す（#276）。GitHub の Latest と mac の成果物は見ない・動かさない。
// 使い方: node scripts/release/publish-center-npm.mjs --version X.Y.Z --sha <commit> --dir <linux の成果物の dir> --packages <build-npm.mjs の outdir> [--execute]
// 順番は arch 別の 2 つ → 入口の bantou-center。途中で失敗しても、入口の latest は前の版のまま。
// 手順: docs/ops/release-by-os.md
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkArtifacts, cli, compareVersions, fail, parseArgs, planRelease, realGh, sha256, until, updaterPubkey } from "./center-assets.mjs";

const LAUNCHER = "bantou-center";
const ARCHES = ["x64", "arm64"];
const REGISTRY = "https://registry.npmjs.org/";
const USAGE = "usage: publish-center-npm.mjs --version X.Y.Z --sha <commit> --dir <dir> --packages <dir> [--execute]";

/** package の中身が、検査済みの linux の成果物と同じ物から出来ているかを見る。 */
function checkPackages({ version, sha, assets, packages }) {
  const read = (name) => {
    try {
      return JSON.parse(readFileSync(join(packages, name, "package.json"), "utf8"));
    } catch {
      return fail(`${name} の package.json を読めない`);
    }
  };
  for (const arch of ARCHES) {
    const name = `${LAUNCHER}-linux-${arch}`;
    const pkg = read(name);
    const asset = assets.find((a) => a.name === `bantou-center-${version}-linux-${arch}`);
    if (pkg.name !== name || pkg.version !== version) fail(`${name} の名前か版が違う: ${pkg.name}@${pkg.version}`);
    if (pkg.bantouCenter?.commit !== sha) fail(`${name} の commit が ${sha} でない: ${pkg.bantouCenter?.commit}`);
    const digest = `sha256:${sha256(readFileSync(join(packages, name, "bin", "bantou-center")))}`;
    if (digest !== asset.digest || `sha256:${pkg.bantouCenter.sha256}` !== asset.digest) fail(`${name} の binary が正式の成果物と違う`);
  }
  const launcher = read(LAUNCHER);
  if (launcher.name !== LAUNCHER || launcher.version !== version) fail(`${LAUNCHER} の名前か版が違う: ${launcher.name}@${launcher.version}`);
  for (const arch of ARCHES) {
    if (launcher.optionalDependencies?.[`${LAUNCHER}-linux-${arch}`] !== version) fail(`${LAUNCHER} が ${arch} の同じ版を指していない`);
  }
}

export async function publishNpm({ version, sha, dir, packages, execute, pubkey, gh, registry = REGISTRY, env = process.env, log = console.log, retryMs = 3000 }) {
  const assets = checkArtifacts({ os: "linux", version, sha, dir, pubkey });
  checkPackages({ version, sha, assets, packages });
  // GitHub の release に linux の正式な asset が揃ってから npm へ出す（tag の SHA もここで見る）
  const plan = planRelease({ os: "linux", version, sha, assets, gh });
  if (plan.create || plan.upload.length) fail(`v${version} の release に linux の asset が揃っていない。先に publish-center-assets.mjs --os linux を流す`);

  const work = mkdtempSync(join(tmpdir(), "bantou-center-npm-"));
  try {
    const npm = (args) => spawnSync("npm", [...args, `--registry=${registry}`], { cwd: work, encoding: "utf8", env });
    /** registry の値。無ければ null。無い以外の失敗は止める。 */
    const view = (spec, field) => {
      const r = npm(["view", spec, field, "--json", "--prefer-online"]);
      if (r.status === 0) return r.stdout.trim() ? JSON.parse(r.stdout) : null;
      if (/E404/.test(r.stderr + r.stdout)) return null;
      return fail(`npm view ${spec} が失敗した: ${r.stderr.trim()}`);
    };
    const latest = () => view(LAUNCHER, "dist-tags.latest");

    const before = latest();
    if (before && compareVersions(before, version) > 0) fail(`npm の latest（${before}）の方が新しい。古い版は出さない`);

    const todo = [];
    for (const name of [...ARCHES.map((a) => `${LAUNCHER}-linux-${a}`), LAUNCHER]) {
      const r = npm(["pack", join(packages, name), "--json", "--pack-destination", work]);
      if (r.status !== 0) fail(`npm pack ${name} が失敗した: ${r.stderr.trim()}`);
      const [{ filename, integrity }] = JSON.parse(r.stdout);
      const there = view(`${name}@${version}`, "dist.integrity");
      if (there === null) todo.push({ name, tgz: join(work, filename) });
      else if (there !== integrity) fail(`npm に中身の違う ${name}@${version} が既に在る`);
    }
    log(JSON.stringify({ version, sha, publish: todo.map((t) => t.name), latest: before }, null, 2));
    if (!execute) return log("何も書き込んでいない（出す時は --execute）");

    for (const { name, tgz } of todo) {
      log(`npm publish ${name}@${version}`);
      const r = npm(["publish", tgz]);
      if (r.status !== 0) fail(`npm publish ${name} が失敗した: ${r.stderr.trim()}`);
    }
    await until(() => latest() === version, retryMs, `npm の latest が ${version} になっていない`);
    log(`出した: ${LAUNCHER}@${version}（npm の latest）`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await cli(async () => {
    const o = parseArgs(process.argv.slice(2), ["version", "sha", "dir", "packages"], USAGE);
    await publishNpm({ ...o, dir: resolve(o.dir), packages: resolve(o.packages), pubkey: updaterPubkey(), gh: realGh });
  });
}
