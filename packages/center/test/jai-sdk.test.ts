import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  findJaiAddon, jaiAddonName, jaiAddonVersion, jaiBundledAddonCandidates,
  jaiChildEnv, jaiSdkVersion, resolveJai,
  JAI_ADDON_PATH_ENV, JAI_SDK_VERSION_FILE, type JaiSdkDeps,
} from "../src/agents/jai/sdk.js";

function setup(options: { env?: NodeJS.ProcessEnv; execPath?: string; packageDir?: string | null; files?: Record<string, string> } = {}): JaiSdkDeps {
  const files = options.files ?? {};
  return {
    env: options.env ?? {},
    execPath: options.execPath ?? "/app/center",
    exists: (path) => Object.hasOwn(files, path),
    readText: (path) => files[path] ?? null,
    packageDir: () => options.packageDir ?? null,
  };
}
const name = jaiAddonName();
const bundled = join("/app/jai-sdk", name);
const packaged = join("/sdk/native", name);
const versionFile = join("/app/jai-sdk", JAI_SDK_VERSION_FILE);

test("SDK: addon の名前と配布物の候補の順序", () => {
  assert.equal(jaiAddonName("darwin", "arm64"), "jai-addon.darwin-arm64.node");
  assert.deepEqual(jaiBundledAddonCandidates("/Applications/bantou-center.app/Contents/MacOS/center", name), [
    join("/Applications/bantou-center.app/Contents/MacOS/jai-sdk", name),
    join("/Applications/bantou-center.app/Contents/Resources/jai-sdk", name),
    join("/Applications/bantou-center.app/Contents/MacOS", name),
  ]);
});

test("SDK: 設定 > env > 配布物 > package の順で選ぶ", () => {
  const deps = setup({ env: { JAI_ADDON_PATH: "/env/addon.node" }, packageDir: "/sdk", files: {
    "/config/addon.node": "", "/env/addon.node": "", [bundled]: "", [packaged]: "",
    "/sdk/package.json": JSON.stringify({ version: "0.1.13" }),
  } });
  assert.deepEqual(findJaiAddon("/config/addon.node", deps), { ok: true, path: "/config/addon.node", source: "config", version: "0.1.13" });
  assert.deepEqual(findJaiAddon(undefined, deps), { ok: true, path: "/env/addon.node", source: "env", version: "0.1.13" });
  const withoutEnv = { ...deps, env: {} };
  assert.deepEqual(findJaiAddon(undefined, withoutEnv), { ok: true, path: bundled, source: "bundled", version: "0.1.13" });
  assert.deepEqual(findJaiAddon(undefined, { ...withoutEnv, exists: (p) => p === packaged }), { ok: true, path: packaged, source: "package", version: "0.1.13" });
});

test("SDK: 指定した設定・env が無い時は他の addon へフォールバックしない", () => {
  const deps = setup({ files: { [bundled]: "", [versionFile]: "0.1.13" } });
  assert.equal(findJaiAddon("/missing/private-config.node", deps).ok, false);
  assert.equal(findJaiAddon(undefined, { ...deps, env: { JAI_ADDON_PATH: "/missing/private-env.node" } }).ok, false);
  assert.equal(findJaiAddon("", deps).ok, false);
  assert.deepEqual(findJaiAddon(undefined, { ...deps, env: { JAI_ADDON_PATH: "" } }), { ok: true, path: bundled, source: "bundled", version: "0.1.13" });
});

test("SDK: package が無い単体 binary は addon の隣の版を読む", () => {
  const deps = setup({ files: { [bundled]: "", [versionFile]: " 0.1.13\n" } });
  assert.deepEqual(findJaiAddon(undefined, deps), { ok: true, path: bundled, source: "bundled", version: "0.1.13" });
});

test("SDK: macOS app の Resources 内から addon と版を見つける", () => {
  const execPath = "/Applications/bantou-center.app/Contents/MacOS/center";
  const resources = "/Applications/bantou-center.app/Contents/Resources/jai-sdk";
  const path = join(resources, name);
  const deps = setup({ execPath, files: { [path]: "", [join(resources, JAI_SDK_VERSION_FILE)]: "0.1.13\n" } });
  assert.deepEqual(findJaiAddon(undefined, deps), { ok: true, path, source: "bundled", version: "0.1.13" });
});

test("SDK: 版は package.json > 実行 file の隣 > addon の隣", () => {
  const deps = setup({ packageDir: "/sdk", files: {
    "/sdk/package.json": JSON.stringify({ version: "0.1.15" }),
    [join("/app", JAI_SDK_VERSION_FILE)]: "0.1.14\n",
    [versionFile]: "0.1.13\n",
  } });
  assert.equal(jaiSdkVersion(bundled, deps), "0.1.15");
  assert.equal(jaiSdkVersion(bundled, { ...deps, packageDir: () => null }), "0.1.14");
  assert.equal(jaiSdkVersion(bundled, setup({ files: { [versionFile]: "0.1.13\n" } })), "0.1.13");
});

test("SDK: 壊れた package.json は版の file へフォールバックする", () => {
  for (const pkg of ["{", "{}", '{"version":123}', '{"version":""}']) {
    const deps = setup({ packageDir: "/sdk", files: { "/sdk/package.json": pkg, [versionFile]: "0.1.13\n" } });
    assert.equal(jaiSdkVersion(bundled, deps), "0.1.13");
  }
  assert.equal(jaiSdkVersion(undefined, setup()), null);
});

test("SDK: addon・版の欠落は失敗として返し、指定 path の値を理由に出さない", () => {
  assert.equal(findJaiAddon(undefined, setup()).ok, false);
  assert.equal(findJaiAddon(undefined, setup({ files: { [bundled]: "" } })).ok, false);
  const result = findJaiAddon("/private/secret/addon.node", setup());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason.includes("/private/secret"), false);
});

test("SDK: 子の env は既存の指定を保持し、未指定なら見つけた addon を足す", () => {
  const deps = setup({ files: { [bundled]: "", [versionFile]: "0.1.13" } });
  const existing = { JAI_ADDON_PATH: "/configured/addon.node", OTHER: "keep" };
  assert.equal(jaiChildEnv(existing, deps), existing);
  const env = { OTHER: "keep" };
  assert.deepEqual(jaiChildEnv(env, deps), { ...env, [JAI_ADDON_PATH_ENV]: bundled });
  assert.deepEqual(env, { OTHER: "keep" });
  assert.equal(jaiChildEnv(env, setup()), env);
});

test("SDK: resolve と名前つき agent の版検査", async () => {
  const deps = setup({ files: { [bundled]: "", [versionFile]: "0.1.13" } });
  const logs: string[] = [];
  const result = await resolveJai(undefined, (message) => { logs.push(message); }, deps);
  assert.equal(result.ok, true);
  assert.equal(logs.length, 1);
  assert.deepEqual(await jaiAddonVersion(bundled, deps), { ok: true, version: "0.1.13" });
  assert.equal((await jaiAddonVersion("/missing.node", deps)).ok, false);
});
