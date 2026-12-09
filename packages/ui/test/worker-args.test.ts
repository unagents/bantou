import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { M_UPDATE_CENTER_SETTINGS, Q_CENTER_SETTINGS, dropNulls } from "../api/graphql-docs";
import { workerArgsOf, workerArgsUpdate } from "../composables/workerArgs";

describe("worker の claude に足す引数（center 共通の設定 workerArgs）", () => {
  test("読み込み: center の値を書いたままの 1 行で欄に出す。未設定・null は空", () => {
    const text = `--settings '{"a":1}'  --verbose`;
    assert.equal(workerArgsOf({ workerArgs: text }), text);
    assert.equal(workerArgsOf({}), "");
    assert.equal(workerArgsOf({ workerArgs: null }), "");
    // GraphQL の null は dropNulls で落ちてから欄に入る
    assert.equal(workerArgsOf(dropNulls({ workerArgs: null })), "");
  });

  test("保存: 変えた時だけ、書いた文字のまま送る（空は削除）。変えなければ送らない", () => {
    assert.equal(workerArgsUpdate("--verbose", "--verbose"), undefined);
    assert.equal(workerArgsUpdate(`--settings '{"a":1}'`, ""), `--settings '{"a":1}'`);
    assert.equal(workerArgsUpdate("  --x  'a b' ", "--x"), "  --x  'a b' ", "trim も分割もしない");
    assert.equal(workerArgsUpdate("", "--verbose"), "");
  });

  test("center への問い合わせ: 読みと保存の応答に workerArgs を含める", () => {
    assert.match(Q_CENTER_SETTINGS, /\bworkerArgs\b/);
    assert.match(M_UPDATE_CENTER_SETTINGS, /\bworkerArgs\b/);
  });
});
