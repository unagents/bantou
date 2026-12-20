import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { jaiAuthOptions } from "../../../src/plugins/jai/auth-options.ts";

function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(import.meta.dirname, ".tmp-jai-auth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root };
  const dir = join(root, ".config", "jai-tui");
  mkdirSync(dir, { recursive: true });
  const write = (value: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(value));
  return { root, env, dir, write };
}

test("新規会話は CLI の保存済み project を SDK に渡し、他の指定を保つ", (t) => {
  const f = fixture(t); f.write({ project: "jai", model: "ignored" });
  const options = { agent: "agent", model: "chosen", cwd: "/workspace" };
  assert.deepEqual(jaiAuthOptions(options, f.env), { ...options, project: "jai" });
  assert.equal("project" in options, false);
});

test("明示 project と resume は CLI 設定で上書きしない", (t) => {
  const f = fixture(t); f.write({ project: "jai" });
  for (const options of [{ project: "explicit" }, { resume: "personal-session" }, { resume: "project-session", project: "explicit" }]) {
    assert.equal(jaiAuthOptions(options, f.env), options);
  }
});

test("設定無し・project 無し・null は個人認証のまま", (t) => {
  const f = fixture(t); const options = {};
  assert.equal(jaiAuthOptions(options, f.env), options);
  for (const value of [{}, { project: null }]) {
    f.write(value); assert.equal(jaiAuthOptions(options, f.env), options);
  }
});

test("XDG_CONFIG_HOME と USERPROFILE を CLI と同じ順序で解決する", (t) => {
  const f = fixture(t); f.write({ project: "home" });
  const xdg = join(f.root, "xdg"); mkdirSync(join(xdg, "jai-tui"), { recursive: true });
  writeFileSync(join(xdg, "jai-tui", "config.json"), JSON.stringify({ project: "xdg" }));
  assert.deepEqual(jaiAuthOptions({}, { ...f.env, XDG_CONFIG_HOME: xdg }), { project: "xdg" });
  assert.deepEqual(jaiAuthOptions({}, { USERPROFILE: f.root, XDG_CONFIG_HOME: "" }), { project: "home" });
});

test("壊れた設定では個人認証へ黙って切り替えず、秘密を含めない失敗を返す", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.dir, "config.json"), "secret-invalid-json");
  assert.throws(() => jaiAuthOptions({}, f.env), /^Error: Invalid jai-tui config for authentication$/);
  for (const value of [[], null, { project: 12 }]) {
    f.write(value); assert.throws(() => jaiAuthOptions({}, f.env), /Invalid jai-tui/);
  }
});

test("環境変数の鍵の組が在る時は project を補わない（SDK は env の鍵と project の鍵を併せて使えない）。片方だけなら今までどおり", (t) => {
  const f = fixture(t); f.write({ project: "jai" });
  const options = { agent: "a" };
  assert.equal(jaiAuthOptions(options, { ...f.env, JAI_API_KEY: "k", JAI_USER_ID: "u" }), options);
  assert.deepEqual(jaiAuthOptions(options, { ...f.env, JAI_API_KEY: "k" }), { agent: "a", project: "jai" });
  // 使わない設定 file の壊れは、起動を止めない
  writeFileSync(join(f.dir, "config.json"), "broken");
  assert.equal(jaiAuthOptions(options, { ...f.env, JAI_API_KEY: "k", JAI_USER_ID: "u" }), options);
});
