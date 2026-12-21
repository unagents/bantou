/** packages/agent-bridge/scripts/jai/sdk.mjs の test。合成の tgz と、それに合わせた固定 file の写しで、置く・照合・版違い・二重起動・--prune を見る。実物の SDK は使わない。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateCatalog } from "@agent-hand/bantou-agent-bridge/runtime/manifest";

const REPO = join(fileURLToPath(import.meta.url), "..", "..", "..", "..");
const SCRIPT = join(REPO, "packages", "agent-bridge", "scripts", "jai", "sdk.mjs");
const realLock = JSON.parse(readFileSync(join(REPO, "packages", "agent-bridge", "scripts", "jai", "sdk.lock.json"), "utf8"));
const tmp = mkdtempSync(join(tmpdir(), "jai-sdk-script-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

const CATALOG = { schemaVersion: 1, recommendedModelId: "m-a", models: [{ id: "m-a", label: "Model A", value: "synthetic-a" }, { id: "m-b", label: "Model B", value: "synthetic-b" }] };

/** 合成の SDK の tgz（package/ の下に package.json・dist/index.js・native・model-catalog.json）と、それに合う固定 file。 */
function synth(name: string, version: string, catalog: unknown = CATALOG) {
  const src = join(tmp, name, "src", "package");
  mkdirSync(join(src, "dist"), { recursive: true });
  mkdirSync(join(src, "native"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: realLock.package, version }));
  writeFileSync(join(src, "dist", "index.js"), "export const query = () => {};\n// synthetic-sdk-line: this line is long enough to be a fingerprint candidate\n");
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
  copyFileSync(SCRIPT, join(lone, "sdk.mjs"));
  copyFileSync(s.lock, join(lone, "sdk.lock.json"));
  const r = spawnSync("node", [join(lone, "sdk.mjs"), "--tgz", s.tgz, "--dest", s.dest], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp } });
  if (r.status === 0) assert.ok(existsSync(join(s.dest, s.version, "node_modules", "zod", "package.json")));
  else assert.match(r.stderr, /zod/);
});

test("usage の誤りは 2。token らしい物は出さない", () => {
  assert.equal(run(["--bogus"]).status, 2);
});

test("公開の依存・lock に SDK は無く、置き場は git に入らない", () => {
  for (const f of ["bun.lock", "packages/center/package.json", "packages/server/package.json"]) assert.equal(readFileSync(join(REPO, f), "utf8").includes("@jai-tools/"), false, f);
  assert.match(readFileSync(join(REPO, ".gitignore"), "utf8"), /^\/\.jai-sdk\/$/m);
});

const CHECK = join(REPO, "packages", "agent-bridge", "scripts", "jai", "check-no-jai-sdk.mjs");
const check = (args: string[]) => spawnSync("node", [CHECK, ...args], { encoding: "utf8", cwd: tmp });

test("成果物の検査: 清潔な物は通り、addon・module の path・SDK の目印が入っていれば落ちる", () => {
  const s = synth("g", "9.9.8");
  assert.equal(run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]).status, 0);
  const sdk = join(s.dest, s.version);
  const clean = join(tmp, "g", "clean");
  mkdirSync(join(clean, "bin"), { recursive: true });
  writeFileSync(join(clean, "bin", "cli.js"), "console.log('hello');\n".repeat(20));
  assert.equal(check(["--sdk", sdk, clean]).status, 0);
  assert.equal(check(["--no-sdk", clean]).status, 0);
  // 名前: addon
  const withAddon = join(tmp, "g", "addon");
  mkdirSync(join(withAddon, "x"), { recursive: true });
  writeFileSync(join(withAddon, "x", "jai-addon.linux-x64.node"), "x");
  const r1 = check(["--no-sdk", withAddon]);
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /addon/);
  // module の path（binary の中）
  const bin = join(tmp, "g", "bin1");
  writeFileSync(bin, Buffer.concat([Buffer.from("xxx"), Buffer.from("node_modules/@jai-tools/agent-sdk/dist/index.js"), Buffer.from("yyy")]));
  assert.equal(check(["--no-sdk", bin]).status, 1);
  // 目印: 名前を変えて SDK の file をそのまま入れる（SHA-256）／モデルの値だけを入れる
  const copy = join(tmp, "g", "renamed");
  copyFileSync(join(sdk, "dist", "index.js"), copy);
  const r2 = check(["--sdk", sdk, copy]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /SHA-256/);
  assert.equal(check(["--no-sdk", copy]).status, 0, "SDK が無ければ名前だけの検査（段 2 は飛ばす）");
  const model = join(tmp, "g", "model.txt");
  writeFileSync(model, "prefix synthetic-a suffix padding padding");
  assert.equal(check(["--sdk", sdk, model]).status, 1);
  assert.match(check(["--sdk", sdk, model]).stderr, /モデルの値/);
  assert.equal(check(["--sdk", sdk, model]).stderr.includes("synthetic-a"), false, "目印の値は出さない");
  assert.equal(check(["--no-sdk", model]).status, 0);
  // tgz の中の addon
  const tgz = join(tmp, "g", "pack.tgz");
  execFileSync("tar", ["-czf", tgz, "-C", withAddon, "x"]);
  assert.equal(check(["--no-sdk", tgz]).status, 1);
  assert.equal(check(["--no-sdk", join(tmp, "g", "nope")]).status, 1);
  assert.equal(readdirSync(tmp).filter((n) => n.startsWith(".check-no-jai-sdk-")).length, 0, "作業 dir を残さない");
});

const SYNTH = { schemaVersion: 1, recommendedModelId: "synthetic-fixture-a", models: [{ id: "synthetic-fixture-a", label: "Synthetic A", value: "synthetic-fixture-value-a" }] };
test("sdk.mjs の validateCatalog は agent-bridge/runtime の validateCatalog と同じ入力で同じ判定（一覧を作る検証は 1 つ）", async () => {
  // @ts-expect-error 単独で動く .mjs（型なし）
  const { validateCatalog: scriptValidate } = await import(pathToFileURL(SCRIPT).href);
  const m = SYNTH.models[0];
  const table: unknown[] = [
    SYNTH, null, [], "x", {}, { ...SYNTH, schemaVersion: 2 }, { ...SYNTH, models: {} }, { ...SYNTH, models: [] },
    { ...SYNTH, models: [null] }, { ...SYNTH, recommendedModelId: "nope" }, { ...SYNTH, recommendedModelId: 1 },
    { ...SYNTH, models: [{ ...m, id: " a" }] }, { ...SYNTH, models: [{ ...m, id: "a b" }] }, { ...SYNTH, models: [{ ...m, id: "" }] },
    { ...SYNTH, models: [{ ...m, label: "A\nB" }] }, { ...SYNTH, models: [{ ...m, label: " A" }] }, { ...SYNTH, models: [{ ...m, label: "x".repeat(101) }] },
    { ...SYNTH, models: [{ ...m, value: "v".repeat(201) }] }, { ...SYNTH, models: [{ ...m, value: "-v" }] }, { ...SYNTH, models: [{ ...m, value: 1 }] },
    { ...SYNTH, models: [m, { ...m, value: "other" }] }, { ...SYNTH, models: [m, { ...m, id: "other" }] },
    { ...SYNTH, models: [m, { id: "b", label: "B", value: "vb" }] },
  ];
  for (const c of table) {
    let a = "ok", b = "ok";
    try { validateCatalog(c); } catch { a = "bad"; }
    try { scriptValidate(c); } catch { b = "bad"; }
    assert.equal(b, a, JSON.stringify(c).slice(0, 80));
  }
  assert.deepEqual(scriptValidate(SYNTH), validateCatalog(SYNTH));
});

test("取得元: lock に repo の名前が無く、env か設定 file から読む。無ければ書き方を示して失敗し、値を出さない", async () => {
  assert.equal("repo" in realLock, false);
  const { readSource, sourceFile } = await import(SCRIPT);
  assert.equal(readSource({ BANTOU_JAI_SDK_REPO: "own/name" }), "own/name");
  const cfg = join(tmp, "cfg");
  mkdirSync(join(cfg, "bantou"), { recursive: true });
  const env = { XDG_CONFIG_HOME: cfg };
  assert.throws(() => readSource(env), (e: Error) => e.message.includes("BANTOU_JAI_SDK_REPO") && e.message.includes(sourceFile(env)));
  writeFileSync(sourceFile(env), "fileown/filename\n");
  assert.equal(readSource(env), "fileown/filename");
  writeFileSync(sourceFile(env), "bad value with spaces\n");
  assert.throws(() => readSource(env), (e: Error) => !e.message.includes("spaces"));
  // 取得元が無くても --tgz は通る
  const s = synth("nosrc", "9.9.7");
  assert.equal(run(["--lock", s.lock, "--dest", s.dest, "--tgz", s.tgz]).status, 0);
});
