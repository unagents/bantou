import assert from "node:assert/strict";
import { test } from "node:test";
import { launchRefusal } from "../src/session-model.js";

test("launchRefusal: 壊れた値は断る・普通の値（一覧に無くても）は通す", () => {
  for (const bad of ["  \t", "-x", "--model", "a\nb", "a\u0007b", "x".repeat(201)]) {
    const w = launchRefusal("claude", null, bad);
    assert.match(w!, /^記録のモデルの値が壊れている（.{0,40}）。session の設定でモデルを選び直す$/s, JSON.stringify(bad));
    assert.doesNotMatch(w!, /[\u0000-\u001f]/);
  }
  for (const ok of ["opus", "opus[1m]", "gpt-5.1-codex-max-high", "x".repeat(200), "claude-sonnet-4-5-20250929"]) assert.equal(launchRefusal("claude", "removed", ok), null);
  assert.equal(launchRefusal("claude", null, null), null);
});
