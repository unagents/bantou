import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeBash } from "../src/temp/bash-policy.js";

// D14: echo・printf は - で始まる語も文字として通す。文字列の判定だけ。command は実行しない。
const OPTS = { stateDir: "/var/lib/bantou-state", cwd: "/work/proj" };
const d = (c: string) => judgeBash(c, OPTS).decision;

test("D14: echo の区切り・option 形の語は allow", () => {
  for (const c of ['echo "---branch"', "echo ---", "echo -n hi", "echo -e 'a\\nb'", "echo -E x", "echo -- x", 'echo "--- x ---"', "git status && echo '--- done'", "printf '%s\\n' -x --y", "printf -- '%s' a", 'printf "---%s\\n" a']) {
    assert.equal(d(c), "allow", c);
  }
});

test("D14: printf -v は ask、リダイレクトは今のまま断る", () => {
  assert.equal(d("printf -v x hi"), "ask");
  assert.notEqual(d('echo "---a" > f'), "allow");
  assert.notEqual(d("echo hi >> f"), "allow");
  assert.notEqual(d("printf x > f"), "allow");
  assert.equal(d('echo "---a" > f'), "deny");
});
