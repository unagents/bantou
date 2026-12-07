import assert from "node:assert/strict";
import { test } from "node:test";
import { isSaveFailedText, loginFailureKind } from "../api/login-failure";

test("loginFailureKind: the center's reason wins; the error text is read only when the center returns no reason", () => {
  assert.equal(loginFailureKind({ ok: true, error: null, reason: null }), null);
  assert.equal(loginFailureKind({ ok: false, error: "x", reason: "save_failed" }), "save_failed");
  assert.equal(loginFailureKind({ ok: false, error: "Invalid code", reason: "other" }), "other");
  assert.equal(loginFailureKind({ ok: false, error: "x", reason: null }), "other");
  // older center: no `reason` at all
  assert.equal(loginFailureKind({ ok: false, error: "Invalid code" }), "invalid_code");
  assert.equal(loginFailureKind({ ok: false, error: "Couldn't save your login" }), "save_failed");
  assert.equal(loginFailureKind({ ok: false, error: "boom" }), "other");
  assert.equal(isSaveFailedText("Couldn't save your login"), true);
  assert.equal(isSaveFailedText(null), false);
});
