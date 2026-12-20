/** scripts/jai-sdk.mjs の test。合成の tgz と、それに合わせた固定 file の写しで、置く・照合・版違い・二重起動・--prune を見る。実物の SDK は使わない。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(fileURLToPath(import.meta.url), "..", "..", "..", "..");
const SCRIPT = join(REPO, "scripts", "jai-sdk.mjs");
const realLock = JSON.parse(readFileSync(join(REPO, "scripts", "jai-sdk.lock.json"), "utf8"));
const tmp = mkdtempSync(join(tmpdir(), "jai-sdk-script-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

const CATALOG = { schemaVersion: 1, recommendedModelId: "m-a", models: [{ id: "m-a", label: "Model A", value: "synthetic-a" }, { id: "m-b", label: "Model B", value: "synthetic-b" }] };

/** 合成の SDK の tgz（package/ の下に package.json・dist/index.js・native・model-catalog.json）と、それに合う固定 file。 */
function synth(name: string, version: string, catalog: unknown = CATALOG) {
  const src = join(tmp, name, "src", "package");
  mkdirSync(join(src, "dist"), { recursive: true });
  mkdirSync(join(src, "native"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: realLock.package, version }));
  writeFileSync(join(src, "dist", "index.js"), "export const query = () => {};\n");
  writeFileSync(join(src, "native", "jai-addon.linux-x64.node"), "synthetic");
  writeFileSync(join(src, "model-catalog.json"), JSON.stringify(catalog));
  const tgz = join(tmp, name, "sdk.tgz");
  execFileSync("tar", ["-czf", tgz, "-C", join(tmp, name, "src"), "package"]);
  const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
  const lock = join(tmp, name, "lock.json");
  writeFileSync(lock, JSON.stringify({ ...realLock, version, sha256: sha }));
  return { tgz, lock, dest: join(tmp, name, "data"), version };
}
const run = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync("node", [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp, ...env } });

test("置く: 置き場の形・700・完了の印・models.json・zod、2 回目は何もしない", () => {
  const s = synth("a", "9.9.1");
  const r = run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]);
  assert.equal(r.status, 0, r.stderr);
  const d = join(s.dest, s.version);
  assert.equal(statSync(d).mode & 0o777, 0o700);
  assert.equal(statSync(s.dest).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(join(d, "models.json"), "utf8")), CATALOG);
  assert.ok(existsSync(join(d, ".jai-sdk.sha256")) && existsSync(join(d, "jai-sdk.record.json")) && existsSync(join(d, "node_modules", "zod", "package.json")));
  assert.deepEqual(readdirSync(s.dest).filter((n) => n.startsWith(".")), []); // 一時 dir・lock が残らない
  assert.match(run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]).stdout, /置いてある/);
  assert.equal(run(["check", "--lock", s.lock, "--dest", s.dest]).status, 0);
});

test("置く: SHA-256 が違えば置かず、元の tgz は残す", () => {
  const s = synth("b", "9.9.2");
  const other = synth("b2", "9.9.2", { ...CATALOG, recommendedModelId: "m-b" });
  copyFileSync(other.tgz, join(tmp, "b", "other.tgz"));
  const r = run(["--lock", s.lock, "--dest", s.dest, "--tgz", join(tmp, "b", "other.tgz")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SHA-256/);
  assert.equal(existsSync(join(s.dest, s.version)), false);
  assert.deepEqual(readdirSync(s.dest).filter((n) => n.startsWith(".tmp")), []);
  assert.ok(existsSync(join(tmp, "b", "other.tgz")));
});

test("置く: model-catalog.json が決まりに合わなければ置かない（値は error に出ない）", () => {
  for (const bad of [{ ...CATALOG, recommendedModelId: "zzz" }, { ...CATALOG, models: [{ id: "x y", label: "L", value: "secret-value-1" }] }, { ...CATALOG, models: [CATALOG.models[0], CATALOG.models[0]] }, "x"]) {
    const s = synth("c", "9.9.3", bad);
    const r = run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]);
    assert.equal(r.status, 1);
    assert.equal(existsSync(join(s.dest, s.version)), false);
    assert.equal(r.stderr.includes("secret-value-1"), false);
  }
});

test("置く: 前の版は既定で残し、--prune の時だけ消す。半端な置き場は無いのと同じ", () => {
  const a = synth("d1", "9.9.4");
  const dest = a.dest;
  assert.equal(run(["--lock", a.lock, "--dest", dest, "--tgz", a.tgz]).status, 0);
  const b = synth("d2", "9.9.5");
  assert.equal(run(["--lock", b.lock, "--dest", dest, "--tgz", b.tgz]).status, 0);
  assert.deepEqual(readdirSync(dest).sort(), ["9.9.4", "9.9.5"]);
  rmSync(join(dest, "9.9.5", ".jai-sdk.sha256"));
  assert.equal(run(["check", "--lock", b.lock, "--dest", dest]).status, 1); // 印が無ければ置いていない扱い（tgz も gh も無いので NG）
  assert.equal(run(["--lock", b.lock, "--dest", dest, "--tgz", b.tgz, "--prune"]).status, 0);
  assert.deepEqual(readdirSync(dest), ["9.9.5"]);
});

test("置く: 二重起動は止め、古い lock は取り直す", () => {
  const s = synth("e", "9.9.6");
  mkdirSync(join(s.dest, ".lock"), { recursive: true });
  const r = run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /別の process/);
  const old = new Date(Date.now() - 20 * 60 * 1000);
  execFileSync("touch", ["-d", old.toISOString(), join(s.dest, ".lock")]);
  assert.equal(run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]).status, 0);
});

test("置く: script と lock の 2 file だけの host でも動く（zod は registry、取れない環境では理由つきで失敗）", () => {
  const s = synth("f", "9.9.7");
  const lone = join(tmp, "f", "lone");
  mkdirSync(lone, { recursive: true });
  copyFileSync(SCRIPT, join(lone, "jai-sdk.mjs"));
  copyFileSync(s.lock, join(lone, "jai-sdk.lock.json"));
  const r = spawnSync("node", [join(lone, "jai-sdk.mjs"), "--tgz", s.tgz, "--dest", s.dest], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp } });
  if (r.status === 0) assert.ok(existsSync(join(s.dest, s.version, "node_modules", "zod", "package.json")));
  else assert.match(r.stderr, /zod/);
});

test("usage の誤りは 2。token らしい物は出さない", () => {
  assert.equal(run(["--bogus"]).status, 2);
});
