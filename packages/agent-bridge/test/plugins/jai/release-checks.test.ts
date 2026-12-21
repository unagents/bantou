import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { jaiDataRoot } from "../../../src/plugins/jai/sdk.ts";

const CHECK = join(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "jai", "check-no-jai-sdk.mjs");
const base = join(process.cwd(), ".tmp");
mkdirSync(base, { recursive: true });
const tmp = mkdtempSync(join(base, "release-checks-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const check = (...args: string[]) => spawnSync("node", [CHECK, "--no-sdk", ...args], { encoding: "utf8", cwd: tmp });

/** 偽の package を tgz にする（実物は使わない）。 */
function tgzOf(name: string, pkg: object, extra: Record<string, string> = {}): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, "package"), { recursive: true });
  writeFileSync(join(dir, "package", "package.json"), JSON.stringify(pkg));
  for (const [rel, body] of Object.entries(extra)) {
    mkdirSync(join(dir, "package", rel, ".."), { recursive: true });
    writeFileSync(join(dir, "package", rel), body);
  }
  const out = join(tmp, `${name}.tgz`);
  const r = spawnSync("tar", ["-czf", out, "-C", dir, "package"]);
  assert.equal(r.status, 0);
  return out;
}

test("tgz の dependencies・optionalDependencies・peerDependencies に workspace: が在れば NG", () => {
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const r = check(tgzOf(`ws-${field}`, { name: "x", version: "1.0.0", [field]: { foo: "workspace:*" } }));
    assert.equal(r.status, 1, field);
    assert.match(r.stderr, /workspace:/, field);
  }
});

test("devDependencies の workspace: は許し、その旨を 1 行出す。無ければ出さない", () => {
  const ok = check(tgzOf("ws-dev", { name: "x", version: "1.0.0", dependencies: { a: "^1.0.0" }, devDependencies: { foo: "workspace:*" } }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.split("\n").filter((l) => /devDependencies/.test(l) && /workspace:/.test(l)).length, 1);
  const none = check(tgzOf("ws-none", { name: "x", version: "1.0.0", devDependencies: { foo: "^1.0.0" } }));
  assert.equal(none.status, 0);
  assert.equal(/workspace:/.test(none.stdout), false);
});

test("認証情報の名前（.npmrc・.env・.env.*・bantou-updater.key・credentials.enc・secret.key・*.pem・id_rsa*）は dir・tgz の中でも NG", () => {
  const names = [".npmrc", ".env", ".env.local", "bantou-updater.key", "credentials.enc", "secret.key", "cert.pem", "id_rsa", "id_rsa.pub"];
  for (const n of names) {
    const d = join(tmp, `cred-dir-${n}`);
    mkdirSync(join(d, "Contents"), { recursive: true });
    writeFileSync(join(d, "Contents", n), "fake");
    const r = check(d);
    assert.equal(r.status, 1, `dir ${n}`);
    assert.ok(r.stderr.includes(n), `dir ${n}`);
    const t = check(tgzOf(`cred-${n.replace(/\W/g, "_")}`, { name: "x", version: "1.0.0" }, { [`lib/${n}`]: "fake" }));
    assert.equal(t.status, 1, `tgz ${n}`);
  }
  const clean = join(tmp, "cred-clean");
  mkdirSync(clean, { recursive: true });
  writeFileSync(join(clean, "environment.js"), "x");
  writeFileSync(join(clean, "my.env.js"), "x");
  assert.equal(check(clean).status, 0);
});

test("漏れ得る名前（.netrc・.git-credentials・.pypirc・*.p12・*.pfx・*.p8・id_ed25519*・id_ecdsa*・*.keystore・*.key）も NG", () => {
  const names = [".netrc", ".git-credentials", ".pypirc", "a.p12", "a.pfx", "AuthKey.p8", "id_ed25519", "id_ed25519.pub", "id_ecdsa", "id_ecdsa.pub", "release.keystore", "server.key", ".env.production"];
  for (const n of names) {
    const d = join(tmp, `cred2-dir-${n}`);
    mkdirSync(join(d, "Contents"), { recursive: true });
    writeFileSync(join(d, "Contents", n), "fake");
    const r = check(d);
    assert.equal(r.status, 1, `dir ${n}`);
    assert.ok(r.stderr.includes(n), `dir ${n}`);
    const t = check(tgzOf(`cred2-${n.replace(/\W/g, "_")}`, { name: "x", version: "1.0.0" }, { [`lib/${n}`]: "fake" }));
    assert.equal(t.status, 1, `tgz ${n}`);
  }
});

test("node_modules の下の *.pem・*.key は NG にしない（node_modules の外の *.key は NG）", () => {
  for (const n of ["ca.pem", "test.key"]) {
    const d = join(tmp, `nm-dir-${n}`);
    mkdirSync(join(d, "node_modules", "dep", "test"), { recursive: true });
    writeFileSync(join(d, "node_modules", "dep", "test", n), "fake");
    assert.equal(check(d).status, 0, `dir ${n}`);
    const t = check(tgzOf(`nm-${n.replace(/\W/g, "_")}`, { name: "x", version: "1.0.0" }, { [`node_modules/dep/test/${n}`]: "fake" }));
    assert.equal(t.status, 0, `tgz ${n}: ${t.stderr}`);
  }
  const out = join(tmp, "nm-outside");
  mkdirSync(join(out, "lib"), { recursive: true });
  writeFileSync(join(out, "lib", "x.key"), "fake");
  assert.equal(check(out).status, 1);
  const pem = join(tmp, "nm-outside-pem");
  mkdirSync(join(pem, "lib"), { recursive: true });
  writeFileSync(join(pem, "lib", "x.pem"), "fake");
  assert.equal(check(pem).status, 1);
});

test(".env.example・.env.sample・.env.template は NG にしない（.env.local は NG）", () => {
  for (const n of [".env.example", ".env.sample", ".env.template"]) {
    const d = join(tmp, `envok-${n}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, n), "A=");
    assert.equal(check(d).status, 0, n);
  }
  const d = join(tmp, "envng");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, ".env.local"), "A=1");
  assert.equal(check(d).status, 1);
});

test("jaiDataRoot は JAI_SDK_HOME（絶対 path）を XDG_DATA_HOME より先に見る（sdk.mjs の dataRoot と同じ）", () => {
  assert.equal(jaiDataRoot({ JAI_SDK_HOME: "/x/home", XDG_DATA_HOME: "/y" }, "/h"), "/x/home");
  assert.equal(jaiDataRoot({ JAI_SDK_HOME: "rel/path", XDG_DATA_HOME: "/y" }, "/h"), "/y/bantou/jai-sdk");
  assert.equal(jaiDataRoot({ JAI_SDK_HOME: "", XDG_DATA_HOME: "/y" }, "/h"), "/y/bantou/jai-sdk");
  assert.equal(jaiDataRoot({}, "/h"), "/h/.local/share/bantou/jai-sdk");
});

test("findSdk は JAI_SDK_HOME（絶対 path）の置き場を見つけ、中身の検査が走る（XDG_DATA_HOME・HOME より先）", () => {
  const lock = JSON.parse(readFileSync(join(dirname(CHECK), "sdk.lock.json"), "utf8"));
  const sdk = join(tmp, "sdkhome", lock.version);
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, "package.json"), "{}");
  writeFileSync(join(sdk, ".jai-sdk.sha256"), "0".repeat(64) + "\n");
  const body = "fake-sdk-file-body-".repeat(10);
  writeFileSync(join(sdk, "lib.bin"), body);
  const art = join(tmp, "art-sdkhome");
  mkdirSync(art, { recursive: true });
  writeFileSync(join(art, "renamed.dat"), body);
  const env = { ...process.env, JAI_SDK_HOME: join(tmp, "sdkhome"), XDG_DATA_HOME: join(tmp, "xdg-empty"), HOME: join(tmp, "home-empty") };
  const r = spawnSync("node", [CHECK, art], { encoding: "utf8", cwd: tmp, env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /中身: SHA-256 の一致/);
  // JAI_SDK_HOME が無ければ（相対 path でも）見つからず、名前の検査だけで通る
  for (const v of ["", "rel/path"]) {
    const n = spawnSync("node", [CHECK, art], { encoding: "utf8", cwd: tmp, env: { ...env, JAI_SDK_HOME: v } });
    assert.equal(n.status, 0, n.stdout + n.stderr);
    assert.match(n.stdout, /中身は SDK が手元に無い/);
  }
});
