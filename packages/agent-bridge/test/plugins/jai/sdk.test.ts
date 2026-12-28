import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findJaiAddon, jaiAddonName, jaiAddonVersion, jaiChildEnv, jaiDataRoot, jaiPlaceState, jaiSdkDir, jaiSdkVersion, readJaiModels, resolveJai,
  JAI_ADDON_PATH_ENV, JAI_REASONS, JAI_SDK_PINNED_VERSION, JAI_SDK_STAMP, type JaiSdkDeps,
} from "../../../src/plugins/jai/sdk.ts";
import { JAI_SETUP_DOC } from "../../../src/plugins/jai/start-failure.ts";

const ROOT = "/data/bantou/jai-sdk";
const V = JAI_SDK_PINNED_VERSION;
const name = jaiAddonName();
const SHA = "a".repeat(64);
const placedFiles = (ver = V, root = ROOT): Record<string, string> => ({
  [join(root, ver, JAI_SDK_STAMP)]: `${SHA}\n`,
  [join(root, ver, "package.json")]: JSON.stringify({ version: ver }),
  [join(root, ver, "dist", "index.js")]: "",
  [join(root, ver, "native", name)]: "",
});
function setup(options: { env?: NodeJS.ProcessEnv; packageDir?: string | null; placedDir?: string | null; files?: Record<string, string> } = {}): JaiSdkDeps {
  const files = options.files ?? {};
  const dirs = new Set(Object.keys(files).flatMap((f) => { const out: string[] = []; for (let d = f; d !== "/" && d !== "."; d = join(d, "..")) out.push(d); return out; }));
  return {
    env: options.env ?? {},
    execPath: "/app/center",
    exists: (path) => dirs.has(path),
    readText: (path) => files[path] ?? null,
    dataRoot: () => ROOT,
    listDir: (p) => [...new Set(Object.keys(files).filter((f) => f.startsWith(p + "/")).map((f) => f.slice(p.length + 1).split("/")[0]!))],
    placedDir: () => options.placedDir ?? null,
    packageDir: () => options.packageDir ?? null,
    requireSdk: true,
  };
}

test("SDK: 固定の版は packages/agent-bridge/scripts/jai/sdk.lock.json と同じ", () => {
  const lock = JSON.parse(readFileSync(new URL("../../../scripts/jai/sdk.lock.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(JAI_SDK_PINNED_VERSION, lock.version);
});

test("SDK: 置き場は XDG_DATA_HOME > ~/.local/share", () => {
  assert.equal(jaiDataRoot({ XDG_DATA_HOME: "/x" }, "/h"), "/x/bantou/jai-sdk");
  assert.equal(jaiDataRoot({}, "/h"), "/h/.local/share/bantou/jai-sdk");
  assert.equal(jaiDataRoot({ XDG_DATA_HOME: "rel" }, "/h"), "/h/.local/share/bantou/jai-sdk");
  assert.equal(jaiAddonName("darwin", "arm64"), "jai-addon.darwin-arm64.node");
});

test("SDK: 置き場の状態（ok・半端・版違い・無い）", () => {
  const st = (files: Record<string, string>) => { const d = setup({ files }); return jaiPlaceState(ROOT, d.exists, d.readText, d.listDir); };
  assert.equal(st(placedFiles()).kind, "ok");
  const noStamp = placedFiles(); delete noStamp[join(ROOT, V, JAI_SDK_STAMP)];
  assert.equal(st(noStamp).kind, "broken");
  assert.equal(st(placedFiles("0.0.1")).kind, "wrong-version");
  assert.equal(st({}).kind, "missing");
});

test("SDK: 解決の順は 明示 > 置き場 > repo の置き場 > package", () => {
  const files = { ...placedFiles(), "/repo/dist/index.js": "", ["/repo/native/" + name]: "", "/repo/package.json": JSON.stringify({ version: V }) };
  const d = setup({ files, placedDir: "/repo", packageDir: "/pkg" });
  const r = findJaiAddon(undefined, d);
  assert.deepEqual(r, { ok: true, path: join(ROOT, V, "native", name), source: "data", version: V });
  assert.equal(jaiSdkDir({ ...d, env: { JAI_SDK_DIR: "/repo" } }), "/repo");
  assert.equal((findJaiAddon(undefined, { ...d, env: { JAI_SDK_DIR: "/repo" } }) as { source: string }).source, "env");
  assert.equal(jaiSdkDir({ ...setup({ files: { "/repo/dist/index.js": "" }, placedDir: "/repo" }) }), "/repo");
  assert.deepEqual(findJaiAddon("/c.node", setup({ files: { ...placedFiles(), "/c.node": "" } })), { ok: true, path: "/c.node", source: "config", version: V });
  assert.deepEqual(findJaiAddon(undefined, setup({ files: { ...placedFiles(), "/e.node": "" }, env: { JAI_ADDON_PATH: "/e.node" } })), { ok: true, path: "/e.node", source: "env", version: V });
});

test("SDK: 指した addon が無ければ他を探さず断る。理由に path を出さない", () => {
  const d = setup({ files: placedFiles() });
  assert.equal(findJaiAddon("/private/secret/addon.node", d).ok, false);
  const r = findJaiAddon("/private/secret/addon.node", d);
  if (!r.ok) assert.equal(r.reason.includes("/private/secret"), false);
  assert.equal(findJaiAddon(undefined, { ...d, env: { JAI_ADDON_PATH: "/missing.node" } }).ok, false);
});

test("SDK: 使えない理由（無い・版違い・壊れ）は別の文で、path を含まない", () => {
  const reasons = new Set<string>();
  const run = (files: Record<string, string>) => { const r = findJaiAddon(undefined, setup({ files })); assert.equal(r.ok, false); if (!r.ok) { reasons.add(r.reason); assert.equal(r.reason.includes("/data"), false); } return r; };
  run({});
  run(placedFiles("0.0.1"));
  const broken = placedFiles(); delete broken[join(ROOT, V, JAI_SDK_STAMP)];
  run(broken);
  assert.equal(reasons.size, 3);
  const noAddon = placedFiles(); delete noAddon[join(ROOT, V, "native", name)];
  run(noAddon);
  const wrong = [...reasons].find((x) => x.includes("版"));
  assert.ok(wrong);
});

test("SDK: 置けば直る理由（無い・版違い・壊れ・addon 無し）は SDK を置く手順（docs/ops/jai-setup.md の 3 節）を指す。無いの文は 0.1.121 までの app の SDK を使わない事も書く", () => {
  const reason = (files: Record<string, string>) => { const r = findJaiAddon(undefined, setup({ files })); assert.equal(r.ok, false); return r.ok ? "" : r.reason; };
  const broken = placedFiles(); delete broken[join(ROOT, V, JAI_SDK_STAMP)];
  const noAddon = placedFiles(); delete noAddon[join(ROOT, V, "native", name)];
  assert.equal(JAI_SETUP_DOC, "docs/ops/jai-setup.md の 3 節");
  for (const r of [reason({}), reason(placedFiles("0.0.1")), reason(broken), reason(noAddon)]) {
    assert.ok(r.includes("手順は docs/ops/jai-setup.md の 3 節"), r);
    assert.equal(r.includes("/data"), false, r);
  }
  assert.match(reason({}), /0\.1\.121 までの app に入っていた SDK は使わない/);
  // 置いても直らない物（対象外の OS・CPU）は手順を指さない
  assert.equal(JAI_REASONS.unsupported("plan9", "mips").includes("jai-setup"), false);
});

test("SDK: 理由の文が指す doc の節は在り、SDK を置く手順と取得元の設定（BANTOU_JAI_SDK_REPO・jai-sdk-source）を書いている", () => {
  const doc = readFileSync(new URL("../../../../../docs/ops/jai-setup.md", import.meta.url), "utf8");
  const sec = doc.split(/^## /m).find((x) => x.startsWith("3. "));
  assert.ok(sec, "docs/ops/jai-setup.md に 3 節が無い");
  assert.match(sec, /^3\. SDK を置く/);
  assert.match(sec, /scripts\/jai\/sdk\.mjs/);
  assert.match(sec, /0\.1\.121 までの app/);
  // 取得元の名前は script（sdk.mjs）の読む物と同じ
  const script = readFileSync(new URL("../../../scripts/jai/sdk.mjs", import.meta.url), "utf8");
  for (const word of ["BANTOU_JAI_SDK_REPO", "jai-sdk-source"]) {
    assert.ok(script.includes(word), `sdk.mjs が ${word} を読まなくなった`);
    assert.ok(sec.includes(word), `3 節に ${word} が無い`);
  }
  assert.match(sec, /XDG_CONFIG_HOME:-~\/\.config\}\/bantou\/jai-sdk-source/);
});

test("SDK: 版は package.json だけ。違う版は使わない", () => {
  const d = setup({ packageDir: "/sdk", files: { "/sdk/package.json": JSON.stringify({ version: "9.9.9" }), "/sdk/dist/index.js": "", ["/sdk/native/" + name]: "" } });
  assert.equal(jaiSdkVersion(undefined, d), "9.9.9");
  const r = findJaiAddon(undefined, d);
  assert.equal(r.ok, false);
  for (const pkg of ["{", "{}", '{"version":123}']) assert.equal(jaiSdkVersion(undefined, setup({ packageDir: "/sdk", files: { "/sdk/package.json": pkg, "/sdk/dist/index.js": "" } })), null);
});

test("SDK: 子の env は既存の指定を保持し、未指定なら見つけた dir と addon を足す", () => {
  const deps = setup({ files: placedFiles() });
  const existing = { JAI_ADDON_PATH: "/configured/addon.node", OTHER: "keep" };
  assert.equal(jaiChildEnv(existing, deps).JAI_ADDON_PATH, "/configured/addon.node");
  const env = { OTHER: "keep" };
  assert.deepEqual(jaiChildEnv(env, deps), { ...env, JAI_SDK_DIR: join(ROOT, V), [JAI_ADDON_PATH_ENV]: join(ROOT, V, "native", name) });
  assert.deepEqual(env, { OTHER: "keep" });
  assert.equal(jaiChildEnv(env, setup()), env);
});

test("SDK: resolve と名前つき agent の版検査", async () => {
  const deps = setup({ files: placedFiles() });
  const logs: string[] = [];
  const result = await resolveJai(undefined, (m) => { logs.push(m); }, deps);
  assert.equal(result.ok, true);
  assert.equal(logs.length, 1);
  assert.deepEqual(await jaiAddonVersion(join(ROOT, V, "native", name), deps), { ok: true, version: V });
  assert.equal((await jaiAddonVersion("/missing.node", deps)).ok, false);
});

test("SDK: 使えない時の code は、理由の文でなく種類から決まる（無い・壊れ = executable_missing、版違い・対象外の CPU = unsupported_platform）", () => {
  const code = (d: JaiSdkDeps, configured?: string) => { const r = findJaiAddon(configured, d); return r.ok ? "ok" : r.code; };
  assert.equal(code(setup()), "executable_missing");
  const broken = placedFiles(); delete broken[join(ROOT, V, JAI_SDK_STAMP)];
  assert.equal(code(setup({ files: broken })), "executable_missing");
  assert.equal(code(setup({ files: placedFiles() }), "/none.node"), "executable_missing");
  assert.equal(code(setup({ files: placedFiles("0.0.1") })), "unsupported_platform");
  assert.equal(code(setup({ files: { "/o/dist/index.js": "", "/o/package.json": JSON.stringify({ version: "0.0.2" }), [`/o/native/${name}`]: "" }, env: { JAI_SDK_DIR: "/o" } })), "unsupported_platform");
  const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "arch", { ...arch, value: "ia32" });
  try { assert.equal(code(setup({ files: placedFiles() })), "unsupported_platform"); } finally { Object.defineProperty(process, "arch", arch); }
});

test("SDK: モデルの一覧は、使う SDK の dir から読む（JAI_SDK_DIR だけで指した時も出る）", () => {
  const files = { "/o/dist/index.js": "", "/o/models.json": JSON.stringify({ mark: "o" }) };
  assert.deepEqual(readJaiModels(setup({ files, env: { JAI_SDK_DIR: "/o" } })), { mark: "o" });
  assert.deepEqual(readJaiModels(setup({ files: { ...placedFiles(), [join(ROOT, V, "models.json")]: JSON.stringify({ mark: "data" }) } })), { mark: "data" });
  assert.equal(readJaiModels(setup({ files: { "/o/dist/index.js": "" }, env: { JAI_SDK_DIR: "/o" } })), null);
});

test("SDK: Release の tag は固定 file の tag、無ければ v<version>。不正な tag は断る。資産の名前は tag で変わらない", async () => {
  const mod = (await import(new URL("../../../scripts/jai/sdk.mjs", import.meta.url).href)) as {
    readLock: (file: string) => { package: string; version: string; tag?: string };
    releaseOf: (lock: { package: string; version: string; tag?: string }) => { tag: string; asset: string };
  };
  const { tag: _tag, ...base } = JSON.parse(readFileSync(new URL("../../../scripts/jai/sdk.lock.json", import.meta.url), "utf8")) as { version: string; tag?: string };
  const dir = mkdtempSync(join(tmpdir(), "jai-lock-"));
  try {
    const lockOf = (extra: Record<string, unknown> = {}) => { const f = join(dir, "sdk.lock.json"); writeFileSync(f, JSON.stringify({ ...base, ...extra })); return mod.readLock(f); };
    assert.equal(mod.releaseOf(lockOf()).tag, `v${base.version}`);
    assert.equal("tag" in lockOf(), false);
    assert.equal(mod.releaseOf(lockOf({ tag: `sdk-v${base.version}` })).tag, `sdk-v${base.version}`);
    assert.equal(mod.releaseOf(lockOf({ tag: `v${base.version}` })).tag, `v${base.version}`);
    assert.equal(mod.releaseOf(lockOf({ tag: `sdk-v${base.version}` })).asset, `jai-tools-agent-sdk-${base.version}.tgz`);
    for (const bad of ["", "-x", "a b", "a/b", "../x", "latest", "sdk-v0.0.0", "v0.0.0", base.version, `sdk-${base.version}`, `sdk-v${base.version}-x`, 1, null]) assert.throws(() => lockOf({ tag: bad }), `tag ${JSON.stringify(bad)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
