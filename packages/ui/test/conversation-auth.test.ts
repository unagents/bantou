import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loginNeededOf } from "../composables/conversationInput";

describe("conversation re-login entry", () => {
  test("shows for login_required and keychain_locked only", () => {
    assert.equal(loginNeededOf("login_required"), true);
    assert.equal(loginNeededOf("keychain_locked"), true);
    assert.equal(loginNeededOf("ok"), false);
    assert.equal(loginNeededOf(null), false);
    assert.equal(loginNeededOf(undefined), false);
  });
});
