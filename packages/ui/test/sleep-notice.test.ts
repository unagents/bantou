import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sleepFailedToast } from "../composables/sleepNotice";
import { S_SESSIONS_CHANGED } from "../api/graphql-docs";

describe("sleepFailedToast", () => {
  test("a sleepFailed event becomes an error toast with the session name and the reason", () => {
    const t = sleepFailedToast({ reason: "sleepFailed", name: "pm1", detail: "依頼が流れた（agent が引継ぎを渡さずに turn を終えた）" });
    assert.deepEqual(t, { title: "pm1 はスリープに至らなかった", description: "依頼が流れた（agent が引継ぎを渡さずに turn を終えた）", color: "error" });
  });
  test("a missing detail gives the fixed text; other events and the client's own refresh give no toast", () => {
    assert.equal(sleepFailedToast({ reason: "sleepFailed", name: "pm1", detail: null })?.description, "スリープに至らなかった");
    assert.equal(sleepFailedToast({ reason: "sleepFailed", name: "pm1" })?.description, "スリープに至らなかった");
    assert.equal(sleepFailedToast({ reason: "sleep", name: "pm1" }), null);
    assert.equal(sleepFailedToast({ reason: "changed", name: "" }), null);
    assert.equal(sleepFailedToast({ reason: "sleepFailed", name: "" }), null);
  });
  test("the subscription asks for detail", () => {
    assert.ok(S_SESSIONS_CHANGED.includes("detail"));
  });
});
