import { describe, expect, test } from "bun:test";
import { openRetryable } from "../composables/tempChat";

describe("openRetryable", () => {
  test("center の reason / code が在ればそれで決める（文に依らない）", () => {
    expect(openRetryable("何でも", { code: "OPERATION_FAILED", reason: "temp_chat_refused" })).toBe(false);
    expect(openRetryable("起動に失敗", { code: "OPERATION_FAILED", reason: "temp_chat_refused" })).toBe(false);
    expect(openRetryable("上限", { reason: "temp_chat_unavailable" })).toBe(false);
    expect(openRetryable("一時チャットを起動できませんでした: claude が止まった", { code: "OPERATION_FAILED", reason: "temp_chat_start_failed" })).toBe(true);
    expect(openRetryable("上限に達した", { reason: "something_transient" })).toBe(true);
    expect(openRetryable("x", { code: "BAD_USER_INPUT" })).toBe(false);
    expect(openRetryable("x", { code: "NOT_FOUND" })).toBe(false);
  });
  test("code・reason が無ければ文の形", () => {
    expect(openRetryable("上限に達した")).toBe(false);
    expect(openRetryable("codex の session は開けない", new Error("x"))).toBe(false);
    expect(openRetryable("claude の起動に失敗した（45 秒）", { code: "OPERATION_FAILED" })).toBe(true);
  });
});
