import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loginActionLabel, loginFinished, loginStateText, pollInterval, remainingText, shouldPoll } from "../composables/agentLogin";

describe("agent login (L4)", () => {
  test("finished states stop polling", () => {
    for (const s of ["SUCCEEDED", "FAILED", "CANCELLED", "TIMEOUT"]) assert.equal(loginFinished(s), true);
    for (const s of ["STARTING", "WAITING_CODE", "WAITING_DEVICE", "VERIFYING"]) assert.equal(loginFinished(s), false);
    assert.equal(shouldPoll({ state: "WAITING_CODE" }, true), true);
    assert.equal(shouldPoll({ state: "WAITING_CODE" }, false), false);
    assert.equal(shouldPoll({ state: "SUCCEEDED" }, true), false);
    assert.equal(shouldPoll(null, true), false);
  });
  test("interval is 1.5 s, longer while hidden", () => {
    assert.equal(pollInterval(false), 1500);
    assert.ok(pollInterval(true) > 1500);
  });
  test("state text", () => {
    assert.equal(loginStateText({ state: "WAITING_CODE", loginUrl: null, reason: null }), "認証の URL を取れなかった。やり直すか、別の画面で開いた認証のコードを貼る");
    assert.equal(loginStateText({ state: "VERIFYING", loginUrl: null, reason: null }), "確かめている…");
    assert.equal(loginStateText({ state: "SUCCEEDED", loginUrl: null, reason: null }), "ログインできた");
    assert.equal(loginStateText({ state: "FAILED", loginUrl: null, reason: "コードが違う" }), "ログインできなかった: コードが違う");
    assert.match(loginStateText({ state: "TIMEOUT", loginUrl: null, reason: null }), /時間切れ/);
  });
  test("remaining time", () => {
    assert.equal(remainingText(600_000, 0), "10:00");
    assert.equal(remainingText(61_500, 0), "1:02");
    assert.equal(remainingText(0, 5_000), "0:00");
  });
  test("menu label", () => {
    assert.equal(loginActionLabel("OK"), "ログインし直す");
    assert.equal(loginActionLabel("NONE"), "ログイン");
    assert.equal(loginActionLabel("UNKNOWN"), "ログイン");
  });
});
