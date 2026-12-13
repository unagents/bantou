import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addSessionDisabledReasonOf, NO_ADD_TARGET_REASON } from "../composables/addSessionTarget";

// Same order as center_mcp.rs::select_target: enabled → server → remote.
describe("addSessionDisabledReasonOf", () => {
  test("enabled: has a target", () => assert.equal(addSessionDisabledReasonOf({ enabled: true }), null));
  test("server only (center off, no remote): has a target", () =>
    assert.equal(addSessionDisabledReasonOf({ enabled: false, server: { host: "192.0.2.1" } }), null));
  test("remote only: has a target", () =>
    assert.equal(addSessionDisabledReasonOf({ enabled: false, remote: { url: "http://h:7910" } }), null));
  test("nothing: disabled with the reason", () => {
    assert.equal(addSessionDisabledReasonOf({ enabled: false }), NO_ADD_TARGET_REASON);
    assert.equal(addSessionDisabledReasonOf({ enabled: false, remote: undefined, server: undefined }), NO_ADD_TARGET_REASON);
  });
});
