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

test("新規会話に jai-tui の config.json の project を補わない（SDK 0.2.0 は project jai の Project の鍵だけで話す）", (t) => {
  const f = fixture(t);
  const options = { agent: "agent", model: "chosen", cwd: "/workspace" };
  for (const value of [{ project: "other" }, { project: "jai", model: "ignored" }, {}, { project: null }]) {
    f.write(value);
    assert.equal(jaiAuthOptions(options, f.env), options);
  }
  assert.equal("project" in options, false);
});

test("明示の project と resume は、そのまま SDK へ渡す（可否は SDK が決める）", (t) => {
  const f = fixture(t); f.write({ project: "other" });
  for (const options of [{ project: "jai" }, { project: "explicit" }, { resume: "session" }, { resume: "session", project: "explicit" }]) {
    assert.equal(jaiAuthOptions(options, f.env), options);
  }
});

test("使わない config.json が壊れていても起動を止めない。個人の鍵の env が在っても同じ", (t) => {
  const f = fixture(t);
  const options = { agent: "a" };
  writeFileSync(join(f.dir, "config.json"), "secret-invalid-json");
  assert.equal(jaiAuthOptions(options, f.env), options);
  for (const value of [[], null, { project: 12 }]) {
    f.write(value); assert.equal(jaiAuthOptions(options, f.env), options);
  }
  assert.equal(jaiAuthOptions(options, { ...f.env, JAI_API_KEY: "k", JAI_USER_ID: "u" }), options);
});
