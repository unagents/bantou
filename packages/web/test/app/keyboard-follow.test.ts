import { test } from "node:test";
import assert from "node:assert/strict";
import { viewportBox } from "../../app/utils/keyboardFollow";

test("keyboard follow: off at PC width (1440x900) and without visualViewport", () => {
  assert.equal(viewportBox({ offsetTop: 0, height: 900 }, true), null);
  assert.equal(viewportBox(null, false), null);
});

test("keyboard follow: phone width pins to the visual viewport", () => {
  assert.deepEqual(viewportBox({ offsetTop: 40.4, height: 500 }, false), { top: 40, height: 500 });
  assert.deepEqual(viewportBox({ offsetTop: -3, height: 844 }, false), { top: 0, height: 844 });
});
