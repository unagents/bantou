import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { defaultEnterMode, enterActionOf, nextLandscape, parseEnterMode } from "../composables/composerEnterMode";

const k = (o: Partial<Parameters<typeof enterActionOf>[0]> = {}) => ({ key: "Enter", shiftKey: false, ...o });
describe("enter mode", () => {
  test("default", () => {
    assert.equal(defaultEnterMode(true), "newline");
    assert.equal(defaultEnterMode(false), "send");
    assert.equal(parseEnterMode("x"), null);
    assert.equal(parseEnterMode("send"), "send");
  });
  test("send mode", () => {
    assert.equal(enterActionOf(k(), "send"), "send");
    assert.equal(enterActionOf(k({ shiftKey: true }), "send"), null);
    assert.equal(enterActionOf(k({ ctrlKey: true }), "send"), "send");
  });
  test("newline mode", () => {
    assert.equal(enterActionOf(k(), "newline"), null);
    assert.equal(enterActionOf(k({ metaKey: true }), "newline"), "send");
    assert.equal(enterActionOf(k({ ctrlKey: true }), "newline"), "send");
  });
  test("composing never sends", () => {
    for (const m of ["send", "newline"] as const) {
      assert.equal(enterActionOf(k({ isComposing: true }), m), null);
      assert.equal(enterActionOf(k({ keyCode: 229 }), m), null);
      assert.equal(enterActionOf(k({ ctrlKey: true }), m, true), null);
    }
  });
  test("landscape ignores height-only changes", () => {
    const a = nextLandscape(null, 390, 844);
    assert.equal(a.landscape, false);
    assert.equal(nextLandscape(a, 390, 300).landscape, false);
    const b = nextLandscape(null, 844, 390);
    assert.equal(nextLandscape(b, 844, 150).landscape, true);
    assert.equal(nextLandscape(b, 390, 844).landscape, false);
  });
});
