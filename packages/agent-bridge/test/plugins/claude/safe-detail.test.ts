import assert from "node:assert/strict";
import { test } from "node:test";
import { safeDetail } from "../../../src/plugins/claude/errors.js";

const M = "claude-sonnet-4-5-20250929";
const FAKE = ["sk-ant-FAKEFAKE12345678", "hunter2pass", "abcdefghijkl", "FAKEKEYVALUE99", "pass:word"];

test("safeDetail: 見直しの表の入力は、値が 1 文字も出ない（モデルの行でない物は行ごと出ない）", () => {
  const inputs = [
    '{"api_key":"sk-ant-FAKEFAKE12345678"}',
    '{"password": "hunter2pass"}',
    "api_key\nFAKEKEYVALUE99",
    "key abcdefghijkl",
    "the token is abcdefghijkl",
    "postgres://user:pass@host/db",
    "user:pass@host",
    "HOME=/home/x\nAPI_KEY=FAKEKEYVALUE99\nPATH=/usr/bin",
    "Authorization: Bearer FAKEKEYVALUE99",
    'name="two words hunter2pass"',
  ];
  for (const i of inputs) {
    const r = safeDetail(i, M);
    assert.equal(r, undefined, i);
    const r2 = safeDetail(`${i}\nmodel not found`, M);
    assert.equal(r2, "model not found");
  }
});

test("safeDetail: モデルの行に鍵が混ざる物は伏せる", () => {
  for (const x of ["password: hunter2pass", "Bearer FAKEKEYVALUE99", "sk-ant-FAKEFAKE12345678", "user:pass@host", "postgres://user:pass@host/db", "api_key=abcdefghijkl", "token abcdefghijkl", "ghp_FAKE1234567890", "AKIAFAKEFAKEFAKEFAKE", "eyJhbGciOi.x.y", "abcdefghijklmnopqrstuvwxyz"]) {
    const r = safeDetail(`invalid model ${M} ${x}`, M)!;
    assert.ok(r.includes(M), r);
    for (const f of [...FAKE, "hunter2", "ghp_", "AKIA", "eyJ", "postgres", "user"]) assert.ok(!r.includes(f), `${x} -> ${r}`);
  }
});

test("safeDetail: モデルの名前 4 種は読める・断りの文が出る", () => {
  for (const m of [M, "opus[1m]", "gpt-5.1-codex-max-high", "claude-3-5-sonnet-20241022"]) {
    assert.equal(safeDetail(`There's an issue with the selected model (${m}). It may not exist.`, m), `There's an issue with the selected model (${m}). It may not exist.`);
  }
  assert.equal(safeDetail("noise\nError: model foo does not exist\nmore", null), "Error: model foo does not exist");
  assert.equal(safeDetail("something else entirely", M), undefined);
  assert.equal(safeDetail(undefined, M), undefined);
  assert.equal(safeDetail("", M), undefined);
  assert.equal(safeDetail("\u0000\u0001\u0002\u0003abc\u0004\u0005", M), undefined);
});

test("safeDetail: 制御文字・ANSI を除く / 伏せてから 200 字に切る / 大きい入力は速い", () => {
  const r = safeDetail(`\u001b[31mmodel\u001b[0m not found \u0007${M}`, M)!;
  assert.equal(r, `model not found ${M}`);
  const long = safeDetail(`model not found ${"word ".repeat(100)}`, M)!;
  assert.ok(long.length <= 200);
  let t = Date.now();
  safeDetail(`model invalid\n${"x".repeat(10 * 1024 * 1024)}`, M);
  assert.ok(Date.now() - t < 50, "10MB");
  t = Date.now();
  safeDetail("a".repeat(100000), M);
  safeDetail(`model invalid ${"a".repeat(100000)}`, M);
  assert.ok(Date.now() - t < 50, "100k");
});
