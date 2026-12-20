// npm に出す package.json の検査（build しない。手元でも流せる）: node --test .github/smoke/pack-manifest.test.mjs
// 公開する package（private でない物）を全部見つけ、build だけ空にした写しで、実物の npm pack を流す。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const root = mkdtempSync(join(tmpdir(), "pack-manifest-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

const publicPackages = readdirSync(join(repo, "packages")).filter((d) => {
  const f = join(repo, "packages", d, "package.json");
  return existsSync(f) && !JSON.parse(readFileSync(f, "utf8")).private;
});
const FORBIDDEN = /"(?:workspace|file|link):/;

let seq = 0;
/** packages/<name> の package.json と files の中身（空の物）を、scripts/ ごと写す。build だけ buildCmd にする。 */
function stage(name, buildCmd = "node -e 0") {
  const top = join(root, `s${++seq}`);
  const dir = join(top, "packages", name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(repo, "scripts", "pack-manifest.mjs"), join(top, "scripts", "pack-manifest.mjs"));
  const pkg = JSON.parse(readFileSync(join(repo, "packages", name, "package.json"), "utf8"));
  pkg.scripts.build = buildCmd;
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  for (const f of pkg.files ?? []) if (!f.startsWith("!")) { mkdirSync(join(dir, f), { recursive: true }); writeFileSync(join(dir, f, "x.txt"), "x"); }
  return dir;
}
const env = (dir) => ({ ...process.env, HOME: dir, npm_config_cache: join(dir, ".npm"), npm_config_userconfig: join(dir, ".npmrc") });
const run = (dir, ...args) => spawnSync("npm", args, { cwd: dir, env: env(dir), encoding: "utf8" });
const packed = (dir) => {
  const tgz = readdirSync(dir).find((f) => f.endsWith(".tgz"));
  return JSON.parse(execFileSync("tar", ["xzOf", join(dir, tgz), "package/package.json"], { encoding: "utf8" }));
};

test("公開する package がある（server・protocol・web）", () => {
  for (const n of ["server", "protocol", "web"]) assert.ok(publicPackages.includes(n), n);
});

for (const name of publicPackages) {
  test(`${name}: npm pack の中の package.json に workspace:・file:・link:・devDependencies・scripts が無い`, () => {
    const dir = stage(name);
    const before = readFileSync(join(dir, "package.json"), "utf8");
    const r = run(dir, "pack", "--pack-destination", dir);
    assert.equal(r.status, 0, r.stderr);
    const text = JSON.stringify(packed(dir));
    assert.doesNotMatch(text, FORBIDDEN);
    const m = packed(dir);
    assert.equal(m.devDependencies, undefined);
    assert.equal(m.scripts, undefined);
    assert.equal(m.name, JSON.parse(before).name);
    assert.equal(readFileSync(join(dir, "package.json"), "utf8"), before, "working tree の package.json が戻る");
    assert.equal(existsSync(join(dir, "node_modules", ".cache", "pack-manifest")), false);
  });
}

test("build が落ちても package.json は替わらない", () => {
  const dir = stage("server", "node -e process.exit(3)");
  const before = readFileSync(join(dir, "package.json"), "utf8");
  const r = run(dir, "pack", "--pack-destination", dir);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(join(dir, "package.json"), "utf8"), before);
});

test("書き換えの後で postpack が走らなかった時は、restore で元に戻る", () => {
  const dir = stage("server");
  const before = readFileSync(join(dir, "package.json"), "utf8");
  const script = join(dir, "..", "..", "scripts", "pack-manifest.mjs");
  const node = (m) => execFileSync("node", [script, m], { cwd: dir });
  node("prepare"); // postpack が走らなかった状態
  assert.notEqual(readFileSync(join(dir, "package.json"), "utf8"), before);
  node("restore");
  assert.equal(readFileSync(join(dir, "package.json"), "utf8"), before);
});
