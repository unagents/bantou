import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { openRetryable } from "../composables/tempChat";

describe("openRetryable", () => {
  test("center の reason / code が在ればそれで決める（文に依らない）", () => {
    assert.equal(openRetryable("何でも", { code: "OPERATION_FAILED", reason: "temp_chat_refused" }), false);
    assert.equal(openRetryable("起動に失敗", { code: "OPERATION_FAILED", reason: "temp_chat_refused" }), false);
    assert.equal(openRetryable("上限", { reason: "temp_chat_unavailable" }), false);
    assert.equal(openRetryable("一時チャットを起動できませんでした: claude が止まった", { code: "OPERATION_FAILED", reason: "temp_chat_start_failed" }), true);
    assert.equal(openRetryable("上限に達した", { reason: "something_transient" }), true);
    assert.equal(openRetryable("x", { code: "BAD_USER_INPUT" }), false);
    assert.equal(openRetryable("x", { code: "NOT_FOUND" }), false);
  });
  test("code・reason が無ければ文の形", () => {
    assert.equal(openRetryable("上限に達した"), false);
    assert.equal(openRetryable("codex の session は開けない", new Error("x")), false);
    assert.equal(openRetryable("claude の起動に失敗した（45 秒）", { code: "OPERATION_FAILED" }), true);
  });
});
