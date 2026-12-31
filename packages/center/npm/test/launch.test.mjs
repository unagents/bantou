// npm 起動ラッパーと package 生成 script の単体試験（#273）。流し方: node --test packages/center/npm/test/launch.test.mjs
// 本物の center は使わない。binary の代わりに sh の script を置く。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT_CONFIG, main, targetPackage } from "../launcher/lib/launch.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "bantou-center-npm-"));
after(() => rmSync(root, { recursive: true, force: true }));
const sha = (s) => createHash("sha256").update(s).digest("hex");
let seq = 0;

test("npx の -c / --package を継いだ環境でも、子の中の npx が動く（#287）", async () => {
  const pkg = join(root, "nested-pkg");
  mkdirSync(pkg, { recursive: true });
  const marker = join(root, "nested-ran");
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "nested-pkg", version: "1.0.0", bin: { "nested-pkg": "cli.sh" } }));
  writeFileSync(join(pkg, "cli.sh"), `#!/bin/sh\necho "$KEEP_ME|$npm_config_yes|$*" > ${marker}\n`);
  chmodSync(join(pkg, "cli.sh"), 0o755);
  const f = fixture(`#!/bin/sh\nexec npx --offline --yes ${pkg} "$@"\n`);
  const env = { ...process.env, HOME: root, npm_config_cache: join(root, "npm-cache"), npm_config_call: "exec bantou-center", npm_config_package: "bantou-center@1.2.3", npm_config_yes: "true", KEEP_ME: "kept" };
  const before = { ...env };
  const r = await run({ resolve: f.resolve, env, argv: ["hello"] });
  assert.equal(r.code, 0);
  assert.equal(readFileSync(marker, "utf8"), "kept|true|hello\n");
  assert.deepEqual(env, before);
});

/** arch 別 package の代わりを作り、それを指す resolve を返す。 */
function fixture(script, { name = "bantou-center-linux-arm64", version = "1.2.3", sha256 } = {}) {
  const base = join(root, `f${++seq}`);
  const dir = join(base, name);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "bantou-center"), script);
  chmodSync(join(dir, "bin", "bantou-center"), 0o755);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, bantouCenter: { sha256: sha256 ?? sha(script) } }));
  const resolve = (id) => {
    const p = join(base, id);
    if (!existsSync(p)) throw new Error(`Cannot find module '${id}'`);
    return p;
  };
  return { base, resolve };
}

function run(o) {
  let text = "";
  const proc = o.proc ?? new EventEmitter();
  return main({ platform: "linux", arch: "arm64", argv: [], env: {}, selfVersion: "1.2.3", proc, stderr: { write: (s) => (text += s) }, ...o }).then((code) => ({ code, text, proc }));
}

test("対応表: linux の x64 と arm64 だけ", () => {
  assert.equal(targetPackage("linux", "x64"), "bantou-center-linux-x64");
  assert.equal(targetPackage("linux", "arm64"), "bantou-center-linux-arm64");
  for (const [p, a] of [["darwin", "arm64"], ["linux", "ia32"], ["linux", "riscv64"], ["win32", "x64"]]) assert.equal(targetPackage(p, a), null);
});

test("未対応の arch は理由を出して 78。何も起こさない", async () => {
  let spawned = false;
  const r = await run({ arch: "riscv64", resolve: () => assert.fail("resolve を呼んだ"), spawnFn: () => (spawned = true) });
  assert.equal(r.code, EXIT_CONFIG);
  assert.match(r.text, /unsupported platform linux\/riscv64\. supported: linux\/x64, linux\/arm64/);
  assert.equal(spawned, false);
});

test("arch 別 package が無い時は 78", async () => {
  const f = fixture("#!/bin/sh\nexit 0\n");
  const r = await run({ arch: "x64", resolve: f.resolve });
  assert.equal(r.code, EXIT_CONFIG);
  assert.match(r.text, /bantou-center-linux-x64 is not installed or is broken/);
});

test("sha256 が合わない binary は起こさず 78", async () => {
  const marker = join(root, "ran-mismatch");
  const f = fixture(`#!/bin/sh\ntouch ${marker}\n`, { sha256: "0".repeat(64) });
  const r = await run({ resolve: f.resolve });
  assert.equal(r.code, EXIT_CONFIG);
  assert.match(r.text, /sha256 mismatch/);
  assert.equal(existsSync(marker), false);
});

test("入口と arch 別 package の版が違えば 78", async () => {
  const f = fixture("#!/bin/sh\nexit 0\n", { version: "1.2.4" });
  const r = await run({ resolve: f.resolve });
  assert.equal(r.code, EXIT_CONFIG);
  assert.match(r.text, /version mismatch: launcher 1\.2\.3, bantou-center-linux-arm64 1\.2\.4/);
});

test("確定した版と違えば起こさず 78。同じなら起こす", async () => {
  const f = fixture("#!/bin/sh\nexit 0\n");
  for (const v of ["1.2.4", ""]) {
    const r = await run({ resolve: f.resolve, env: { BANTOU_CENTER_EXPECT_VERSION: v }, spawnFn: () => assert.fail("起こした") });
    assert.equal(r.code, EXIT_CONFIG);
    assert.match(r.text, /version mismatch: expected/);
  }
  assert.equal((await run({ resolve: f.resolve, env: { BANTOU_CENTER_EXPECT_VERSION: "1.2.3" } })).code, 0);
});

test("引数をそのまま渡し、終了コードをそのまま返す", async () => {
  const out = join(root, "args-out");
  const f = fixture(`#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> ${out}; done\nexit 73\n`);
  const r = await run({ resolve: f.resolve, argv: ["--service", "--config", "/x y/config.json", "--version"] });
  assert.equal(r.code, 73);
  assert.deepEqual(readFileSync(out, "utf8").trimEnd().split("\n"), ["--service", "--config", "/x y/config.json", "--version"]);
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) assert.equal(r.proc.listenerCount(s), 0);
});

for (const [sig, code] of [["SIGTERM", 42], ["SIGHUP", 43], ["SIGINT", 44]]) {
  test(`${sig} を子へ渡し、子の終了コードで終わる`, async () => {
    const ready = join(root, `ready-${sig}`);
    const f = fixture(`#!/bin/sh\ntrap 'exit 42' TERM\ntrap 'exit 43' HUP\ntrap 'exit 44' INT\ntouch ${ready}\nwhile :; do sleep 0.1; done\n`);
    const proc = new EventEmitter();
    const p = run({ resolve: f.resolve, proc });
    for (let i = 0; i < 100 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(existsSync(ready), true);
    proc.emit(sig);
    assert.equal((await p).code, code);
  });
}

test("子が signal で死んだ時は 128 + 番号", async () => {
  const f = fixture("#!/bin/sh\nkill -KILL $$\n");
  assert.equal((await run({ resolve: f.resolve })).code, 137);
});

test("実行できない binary は 78", async () => {
  const f = fixture("#!/bin/sh\nexit 0\n");
  chmodSync(join(f.base, "bantou-center-linux-arm64", "bin", "bantou-center"), 0o644);
  const r = await run({ resolve: f.resolve });
  assert.equal(r.code, EXIT_CONFIG);
  assert.match(r.text, /cannot start/);
});

// ---- package 生成 script ----
const buildScript = join(here, "..", "..", "scripts", "build-npm.mjs");
function buildFixture(mutate = () => {}) {
  const base = join(root, `b${++seq}`);
  mkdirSync(join(base, "bin"), { recursive: true });
  const files = ["x64", "arm64"].map((arch) => {
    const body = `#!/bin/sh\necho ${arch}\n`;
    const filename = `bantou-center-9.8.7-linux-${arch}`;
    writeFileSync(join(base, "bin", filename), body);
    return { os: "linux", arch, filename, sha256: sha(body), size: body.length };
  });
  const manifest = { version: "9.8.7", commit: "abc", dirty: false, files };
  mutate(manifest);
  writeFileSync(join(base, "manifest.json"), JSON.stringify(manifest));
  const r = spawnSync(process.execPath, [buildScript, "--manifest", join(base, "manifest.json"), "--bindir", join(base, "bin"), "--outdir", join(base, "out")], { encoding: "utf8" });
  return { base, out: join(base, "out"), r, manifest };
}

test("build-npm: 3 つの package を作る（版・arch・sha256・実行 bit）", async () => {
  const { out, r, manifest } = buildFixture();
  assert.equal(r.status, 0, r.stderr);
  const launcher = JSON.parse(readFileSync(join(out, "bantou-center", "package.json"), "utf8"));
  assert.equal(launcher.version, "9.8.7");
  const license = readFileSync(join(here, "..", "..", "..", "..", "LICENSE"), "utf8");
  for (const name of ["bantou-center", "bantou-center-linux-x64", "bantou-center-linux-arm64"]) {
    assert.equal(JSON.parse(readFileSync(join(out, name, "package.json"), "utf8")).license, "MIT");
    assert.equal(readFileSync(join(out, name, "LICENSE"), "utf8"), license);
  }
  assert.deepEqual(launcher.bin, { "bantou-center": "bin/bantou-center.mjs" });
  assert.deepEqual(launcher.optionalDependencies, { "bantou-center-linux-x64": "9.8.7", "bantou-center-linux-arm64": "9.8.7" });
  for (const f of manifest.files) {
    const dir = join(out, `bantou-center-linux-${f.arch}`);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.deepEqual([pkg.version, pkg.os, pkg.cpu, pkg.bantouCenter.sha256], ["9.8.7", ["linux"], [f.arch], f.sha256]);
    assert.equal(sha(readFileSync(join(dir, "bin", "bantou-center"))), f.sha256);
    assert.equal(statSync(join(dir, "bin", "bantou-center")).mode & 0o777, 0o755);
  }
  // 作った package を、生成した入口の lib から起こせる（resolve は出力の dir を指す）
  const { main: built } = await import(join(out, "bantou-center", "lib", "launch.mjs"));
  const code = await built({ platform: "linux", arch: "x64", argv: [], env: {}, proc: new EventEmitter(), stderr: { write() {} }, resolve: (id) => join(out, id) });
  assert.equal(code, 0);
});

test("build-npm: sha256 が合わない・dirty・arch の欠けは断り、何も書かない", () => {
  const cases = [
    [(m) => (m.files[1].sha256 = "0".repeat(64)), /sha256 mismatch/],
    [(m) => (m.files[0].size += 1), /size mismatch/],
    [(m) => (m.dirty = true), /dirty/],
    [(m) => m.files.pop(), /0 entries for linux\/arm64/],
  ];
  for (const [mutate, message] of cases) {
    const { out, r } = buildFixture(mutate);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.equal(existsSync(out), false);
  }
});
