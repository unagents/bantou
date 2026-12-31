// 個別に build した Linux の 2 arch をまとめる script（#276。scripts/merge-linux.mjs）と、package.json の正式な build の入口。build・署名・通信はしない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const PUBKEY = json(at("../../desktop/src-tauri/tauri.conf.json")).plugins.updater.pubkey as string;
const SHA = "a".repeat(40);
type Arch = "x64" | "arm64";
interface Change { version?: string; commit?: string; dirty?: boolean; bunVersion?: string; serverVersion?: string; pubkey?: string }

function world(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "merge-linux-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const part = (arch: Arch, c: Change = {}) => {
    const dir = mkdtempSync(join(root, `${arch}-`));
    const version = c.version ?? "0.2.0";
    const filename = `bantou-center-${version}-linux-${arch}`;
    const body = Buffer.from(`${arch} opts.envValue : "${c.pubkey ?? PUBKEY}"`);
    writeFileSync(join(dir, filename), body);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      version, serverVersion: c.serverVersion ?? "0.15.6", bunVersion: c.bunVersion ?? "1.3.9", commit: c.commit ?? SHA, dirty: c.dirty ?? false,
      files: [{ os: "linux", arch, filename, sha256: createHash("sha256").update(body).digest("hex"), size: body.length, bunTarget: `bun-linux-${arch}` }],
    }));
    return dir;
  };
  const merge = (x64: string, arm64: string, outdir = join(root, "out")) => {
    const r = spawnSync(process.execPath, [at("../scripts/merge-linux.mjs"), "--sha", SHA, "--x64", x64, "--arm64", arm64, "--outdir", outdir], { encoding: "utf8" });
    return { ok: r.status === 0, stderr: r.stderr, outdir };
  };
  return { root, part, merge };
}

test("2 arch を 1 つの manifest にまとめ、元の dir は変えない", (t) => {
  const w = world(t);
  const [x64, arm64] = [w.part("x64"), w.part("arm64")];
  const before = readFileSync(join(x64, "manifest.json"), "utf8");
  const r = w.merge(x64, arm64);
  assert.ok(r.ok, r.stderr);
  const m = json(join(r.outdir, "manifest.json"));
  assert.deepEqual([m.version, m.commit, m.dirty, m.files.map((f: { arch: string }) => f.arch)], ["0.2.0", SHA, false, ["x64", "arm64"]]);
  assert.deepEqual(readdirSync(r.outdir).sort(), ["SHA256SUMS", "bantou-center-0.2.0-linux-arm64", "bantou-center-0.2.0-linux-x64", "manifest.json"]);
  for (const f of m.files) assert.equal(createHash("sha256").update(readFileSync(join(r.outdir, f.filename))).digest("hex"), f.sha256);
  assert.equal(readFileSync(join(x64, "manifest.json"), "utf8"), before);
  // 上書きしない
  assert.match(w.merge(x64, arm64).stderr, /上書きしない/);
});

test("版・commit・bun・server・公開鍵・hash・dirty・arch が合わない時は断り、何も残さない", (t) => {
  const w = world(t);
  const bad: [Change, RegExp][] = [
    [{ version: "0.2.1" }, /version が違う/],
    [{ commit: "b".repeat(40) }, /commit が/],
    [{ bunVersion: "1.3.13" }, /bunVersion が違う/],
    [{ serverVersion: "0.15.5" }, /serverVersion が違う/],
    [{ pubkey: "other" }, /公開鍵が入っていない/],
    [{ dirty: true }, /dirty/],
  ];
  for (const [change, reason] of bad) assert.match(w.merge(w.part("x64"), w.part("arm64", change)).stderr, reason);
  const changed = w.part("arm64");
  writeFileSync(join(changed, "bantou-center-0.2.0-linux-arm64"), "changed");
  assert.match(w.merge(w.part("x64"), changed).stderr, /manifest は/);
  assert.match(w.merge(w.part("x64"), w.part("x64")).stderr, /linux-arm64 だけの manifest でない/);
  mkdirSync(join(w.root, "empty"));
  assert.match(w.merge(w.part("x64"), join(w.root, "empty")).stderr, /ENOENT/);
  assert.ok(!readdirSync(w.root).some((n) => n.startsWith("out")));
});

test("sidecar の記録: 同じ commit・同じ中身の時だけ通す", (t) => {
  const root = mkdtempSync(join(tmpdir(), "prebuilt-sidecar-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "src-tauri", "binaries");
  mkdirSync(join(root, "scripts"));
  mkdirSync(bin, { recursive: true });
  const script = join(root, "scripts", "prebuilt-sidecar.mjs");
  writeFileSync(script, readFileSync(at("../../desktop/scripts/prebuilt-sidecar.mjs")));
  writeFileSync(join(root, "package.json"), '{"version":"0.2.0"}');
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: root });
  const commit = () => assert.equal(git("commit", "-q", "--allow-empty", "-m", "x").status, 0);
  const run = (mode: string) => spawnSync(process.execPath, [script, mode], { encoding: "utf8" });
  const center = join(bin, "bantou-center-aarch64-apple-darwin");
  git("init", "-q");
  commit();
  assert.match(run("check").stderr, /先に packages\/center/);
  writeFileSync(center, "a");
  writeFileSync(join(bin, "bantou-pty-wrapper-aarch64-apple-darwin"), "b");
  assert.equal(run("write").status, 0);
  assert.equal(run("check").status, 0);
  writeFileSync(center, "changed");
  assert.match(run("check").stderr, /違う/);
  writeFileSync(center, "a");
  commit();
  assert.match(run("check").stderr, /違う/); // 前の commit の物
});

test("正式な build の入口は arch ごとの個別だけで、呼び先が在り、出力の dir が分かれている", () => {
  const center = json(at("../package.json")).scripts as Record<string, string>;
  const desktop = json(at("../../desktop/package.json")).scripts as Record<string, string>;
  const official = (s: Record<string, string>) => Object.keys(s).filter((k) => /^build:(linux|mac)/.test(k)).sort();
  assert.deepEqual(official(center), ["build:linux:arm64", "build:linux:x64", "build:mac:arm64"]);
  assert.deepEqual(official(desktop), ["build:mac:arm64"]);
  for (const arch of ["x64", "arm64"]) assert.match(center[`build:linux:${arch}`]!, new RegExp(`build-linux\\.ts --arch ${arch} --outdir dist-bin/linux-${arch}$`));
  // Mac の sidecar は center の入口が 1 回だけ作る。desktop の入口は、同じ commit の物かを見て使い、作り直さない
  assert.match(center["build:mac:arm64"]!, /build-sidecar\.ts --target aarch64-apple-darwin && node \S+prebuilt-sidecar\.mjs write$/);
  const [check, build] = desktop["build:mac:arm64"]!.split(" && tauri ");
  assert.equal(check, "node scripts/prebuilt-sidecar.mjs check");
  const over = JSON.parse(/^build --target aarch64-apple-darwin --no-bundle --config '(.+)'$/.exec(build!)![1]!);
  const before = json(at("../../desktop/src-tauri/tauri.conf.json")).build.beforeBuildCommand as string;
  assert.equal(`bun run build:sidecar && ${over.build.beforeBuildCommand}`, before); // 元の設定との差は sidecar の作り直しだけ
  for (const k of [...official(center), "merge:linux", "sign:manifest"]) {
    for (const p of center[k]!.match(/\S+\.(ts|mjs)/g)!) assert.ok(existsSync(at(`../${p}`)), `${k}: ${p}`);
  }
});
