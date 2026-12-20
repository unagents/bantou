/**
 * 非公開の JAI の SDK の取り方: 取得の script（packages/agent-bridge/scripts/jai/sdk.mjs）、center が SDK を読む場所（sdk.ts）、build の部品（packages/agent-bridge/scripts/jai/stage.ts）。
 * 本物の SDK は使わない（偽の tgz を作る）。network にも出ない。
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkJaiSdk, isPlaced, placeJaiSdk, readLock, releaseOf } from "../../agent-bridge/scripts/jai/sdk.mjs";
import { findJaiAddon, jaiAddonName, jaiRepoRoot, jaiSdkDir, jaiSdkVersion, loadJaiSdk, placedJaiSdkDir, JAI_SDK_VERSION_FILE, type JaiSdkDeps } from "../src/agents/jai/sdk.js";
import { JAI_ABSENT_FILE, jaiBuildArtifact as buildArtifact, jaiBuildDefine as buildDefine, stageJaiAddon as stageAddon } from "../../agent-bridge/scripts/jai/index.ts";
import { jaiBuildHost as host } from "../scripts/jai-host.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const name = jaiAddonName();
const silent = () => {};

function dirOf(t: TestContext): string {
  const d = mkdtempSync(join(tmpdir(), "jai-sdk-source-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** 偽の SDK の tgz（npm pack と同じく package/ の下）と、それを指す固定。 */
function fakeSdk(dir: string, version = "9.9.9", pkgVersion = version) {
  const pkg = join(dir, "src", "package");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  mkdirSync(join(pkg, "native"));
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: pkgVersion, type: "module" }));
  writeFileSync(join(pkg, "dist", "index.js"), `export const query = () => "fake ${version}";\n`);
  writeFileSync(join(pkg, "native", name), "addon");
  const tgz = join(dir, "sdk.tgz");
  execFileSync("tar", ["-czf", tgz, "-C", join(dir, "src"), "package"]);
  const lock = { package: "@jai-tools/agent-sdk", version, sha256: createHash("sha256").update(readFileSync(tgz)).digest("hex"), repo: "example/none" };
  const root = join(dir, "root");
  mkdirSync(join(root, "packages", "agent-bridge", "scripts", "jai"), { recursive: true });
  writeFileSync(join(root, "packages", "agent-bridge", "scripts", "jai", "sdk.lock.json"), JSON.stringify(lock));
  return { tgz, lock, root };
}

const deps = (o: Partial<JaiSdkDeps> = {}): JaiSdkDeps => ({ env: {}, execPath: "/app/center", exists: existsSync, readText: (p) => (existsSync(p) ? readFileSync(p, "utf8") : null), packageDir: () => null, ...o });

test("固定 file: 版と SHA-256 を持ち、公開の依存と lock に SDK は無い", () => {
  const lock = readLock();
  assert.equal(lock.package, "@jai-tools/agent-sdk");
  assert.deepEqual(releaseOf(lock), { tag: `v${lock.version}`, asset: `jai-tools-agent-sdk-${lock.version}.tgz` });
  for (const f of ["bun.lock", "packages/center/package.json"]) assert.equal(readFileSync(join(REPO, f), "utf8").includes("@jai-tools/"), false, f);
  assert.equal(existsSync(join(REPO, "bunfig.toml")), false);
  // 置き場は git に入らない
  assert.match(readFileSync(join(REPO, ".gitignore"), "utf8"), /^\/\.jai-sdk\/$/m);
});

test("取得: 照合に通った tgz を .jai-sdk/<版>/ へ置く（置き場は 700、途中の物は残さない、2 度目は何もしない）", (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t));
  assert.equal(checkJaiSdk({ lock, root, tgz }).ok, true);
  assert.equal(existsSync(join(root, ".jai-sdk")), false, "--check は置かない");
  const dest = placeJaiSdk({ lock, root, tgz, log: silent });
  assert.equal(dest, join(root, ".jai-sdk", lock.version));
  assert.equal(statSync(join(root, ".jai-sdk")).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(join(root, ".jai-sdk")), [lock.version]);
  assert.equal(isPlaced(lock, root), true);
  assert.equal(placedJaiSdkDir(root), dest);
  // 置いてあれば tgz を見ない
  assert.equal(placeJaiSdk({ lock, root, tgz: "/missing.tgz", log: silent }), dest);
  assert.equal(existsSync(tgz), true);
});

test("取得: SHA-256 が違えば、取った物を消して失敗する（手元の tgz は残す）。固定が変われば置き直す", (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t));
  const wrong = { ...lock, sha256: "0".repeat(64) };
  assert.equal(checkJaiSdk({ lock: wrong, root, tgz }).ok, false);
  assert.throws(() => placeJaiSdk({ lock: wrong, root, tgz, log: silent }), /SHA-256/);
  assert.deepEqual(readdirSync(join(root, ".jai-sdk")), []);
  assert.equal(existsSync(tgz), true);
  placeJaiSdk({ lock, root, tgz, log: silent });
  assert.equal(isPlaced(wrong, root), false, "別の SHA-256 の固定には、置いた物を使わない");
});

test("取得: tgz の中の版が固定と違えば置かない", (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t), "9.9.9", "9.9.8");
  assert.throws(() => placeJaiSdk({ lock, root, tgz, log: silent }), /版/);
  assert.equal(placedJaiSdkDir(root), null);
});

test("取得: 固定 file の形が違えば読まない", (t) => {
  const f = join(dirOf(t), "lock.json");
  for (const v of [{}, { package: "@jai-tools/agent-sdk", version: "../x", sha256: "0".repeat(64), repo: "a/b" }, { package: "@jai-tools/agent-sdk", version: "1.0.0", sha256: "00", repo: "a/b" }]) {
    writeFileSync(f, JSON.stringify(v));
    assert.throws(() => readLock(f), /形が違う/);
  }
});

test("取得: 使い方の誤りは 2、gh の失敗は理由だけを出す（token を出さない）", (t) => {
  const script = join(REPO, "packages", "agent-bridge", "scripts", "jai", "sdk.mjs");
  assert.equal(spawnSync(process.execPath, [script, "--what"], { encoding: "utf8" }).status, 2);
  const { lock, root } = fakeSdk(dirOf(t));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho 'release not found' >&2\necho \"$GH_TOKEN\" >&2\nexit 1\n", { mode: 0o755 });
  const old = { PATH: process.env.PATH, GH_TOKEN: process.env.GH_TOKEN };
  Object.assign(process.env, { PATH: `${bin}:${old.PATH}`, GH_TOKEN: "secret-token" });
  try {
    const r = checkJaiSdk({ lock, root });
    assert.equal(r.ok, false);
    assert.match(r.detail, /release not found/);
    assert.equal(r.detail.includes("secret-token"), false);
    assert.throws(() => placeJaiSdk({ lock, root, log: silent }), (e: Error) => /release not found/.test(e.message) && !e.message.includes("secret-token"));
  } finally {
    process.env.PATH = old.PATH;
    if (old.GH_TOKEN === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = old.GH_TOKEN;
  }
  assert.deepEqual(readdirSync(join(root, ".jai-sdk")), []);
});

test("SDK: repo root は固定 file の在る dir（sdk.ts を移したら、深さも直す）", () => {
  const root = jaiRepoRoot();
  assert.ok(root);
  assert.equal(existsSync(join(root, "packages", "agent-bridge", "scripts", "jai", "sdk.lock.json")), true);
});

test("SDK: 設定 > env > repo の置き場 > 配布物 > package の順で選ぶ", (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t));
  const dir = placeJaiSdk({ lock, root, tgz, log: silent });
  const bundled = join("/app/jai-sdk", name);
  const here = new Set([bundled, "/config.node", "/env.node", join("/sdk/native", name), join(dir, "native", name)]);
  const d = deps({ placedDir: () => placedJaiSdkDir(root), packageDir: () => "/sdk", exists: (p) => here.has(p), embedded: false });
  assert.deepEqual(findJaiAddon(undefined, d), { ok: true, path: join(dir, "native", name), source: "placed", version: "9.9.9" });
  assert.equal(jaiSdkVersion(undefined, d), "9.9.9");
  const config = findJaiAddon("/config.node", d);
  assert.equal(config.ok && config.source, "config");
  const env = findJaiAddon(undefined, { ...d, env: { JAI_ADDON_PATH: "/env.node" } });
  assert.equal(env.ok && env.source, "env");
  assert.equal(jaiSdkDir({ ...d, placedDir: () => null }), "/sdk");
});

test("SDK: 置き場の SDK を読み込む。どこにも無ければ理由を投げ、addon だけが在っても使えないと答える", async (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t));
  placeJaiSdk({ lock, root, tgz, log: silent });
  const sdk = await loadJaiSdk(deps({ placedDir: () => placedJaiSdkDir(root) }));
  assert.equal((sdk.query as unknown as () => string)(), "fake 9.9.9");
  await assert.rejects(loadJaiSdk(deps()), /JAI の SDK（@jai-tools\/agent-sdk）の本体が無い/);
  const only = deps({ exists: () => true, readText: () => "0.1.13", embedded: false });
  const r = findJaiAddon(undefined, only);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /本体が無い/);
  // 配布した app（SDK の ts が binary に入っている）は、隣の addon だけで足りる
  assert.equal(findJaiAddon(undefined, { ...only, embedded: true }).ok, true);
});

test("build: SDK が在れば addon と版を写し、入口を相対の path で渡す。無ければ JAI 抜きで通し、必須の指定なら止まる", (t) => {
  const { tgz, lock, root } = fakeSdk(dirOf(t));
  const dir = placeJaiSdk({ lock, root, tgz, log: silent });
  const out = join(root, "out");
  const artifact = buildArtifact(host, undefined, dir, {});
  assert.ok(artifact);
  assert.equal(artifact.version, "9.9.9");
  const [flag, value] = buildDefine(host, artifact);
  assert.equal(flag, "--define");
  assert.match(value ?? "", /^BANTOU_JAI_SDK_ENTRY="(\.\.\/)+.*dist\/index\.js"$/);
  stageAddon(host, out, artifact, { mark: true });
  assert.deepEqual(readdirSync(out).sort(), [JAI_SDK_VERSION_FILE, name].sort());

  assert.equal(buildArtifact(host, undefined, null, {}), null);
  assert.deepEqual(buildDefine(host, null), []);
  // 前の build の addon を残さない
  stageAddon(host, out, null, { mark: true });
  assert.deepEqual(readdirSync(out), [JAI_ABSENT_FILE]);
  stageAddon(host, out, artifact, { mark: true });
  assert.equal(existsSync(join(out, JAI_ABSENT_FILE)), false);

  assert.throws(() => buildArtifact(host, undefined, null, { BANTOU_REQUIRE_JAI_SDK: "1" }), /JAI SDK is missing/);
  assert.throws(() => buildArtifact(host, "bun-plan9-x64", null, {}), /Unsupported/);
  // SDK は在るが、対象の addon が無い
  assert.throws(() => buildArtifact(host, process.platform === "linux" ? "bun-darwin-x64" : "bun-linux-x64", dir, {}), /addon for build target is missing/);
});
