import { test } from "node:test";
import assert from "node:assert/strict";
import { isZoomed, keyboardShown, viewportBox } from "../../app/utils/keyboardViewport";

test("keyboard follow: off at PC width (1440x900) and without visualViewport", () => {
  assert.equal(viewportBox({ offsetTop: 0, height: 900 }, true), null);
  assert.equal(viewportBox(null, false), null);
});

test("keyboard follow: phone width pins to the visual viewport", () => {
  assert.deepEqual(viewportBox({ offsetTop: 40.4, height: 500 }, false), { top: 40, height: 500 });
  assert.deepEqual(viewportBox({ offsetTop: -3, height: 844 }, false), { top: 0, height: 844 });
});

test("keyboard follow: a pinch zoom (scale not 1) is left alone", () => {
  assert.equal(isZoomed({ scale: 1 }), false);
  assert.equal(isZoomed({ scale: 2.5 }), true);
  assert.equal(isZoomed({ scale: 0.8 }), true);
  assert.equal(isZoomed(null), false);
});

test("keyboard follow: a shorter visual viewport at the same width is the keyboard; a width change is not", () => {
  const base = { width: 390, height: 844 };
  // iOS / Chrome default: the layout viewport keeps its height
  assert.equal(keyboardShown({ width: 390, height: 500 }, 844, base), true);
  assert.equal(keyboardShown({ width: 390, height: 800 }, 844, base), true);
  // Android shrinking both viewports: a large drop from the height without the keyboard
  assert.equal(keyboardShown({ width: 390, height: 500 }, 500, base), true);
  assert.equal(keyboardShown({ width: 390, height: 800 }, 800, base), false);
  // rotation / window resize
  assert.equal(keyboardShown({ width: 844, height: 390 }, 390, base), false);
  assert.equal(keyboardShown({ width: 390, height: 844 }, 844, base), false);
  // no base yet (opened with the keyboard in) / rotated with the keyboard in: below the layout viewport is the keyboard
  assert.equal(keyboardShown({ width: 390, height: 500 }, 844, null), true);
  assert.equal(keyboardShown({ width: 844, height: 200 }, 390, base), true);
  assert.equal(keyboardShown({ width: 390, height: 844 }, 844, null), false);
});

test("keyboard follow: a touch device at PC width (iPad landscape) is pinned; a mouse is not", () => {
  assert.deepEqual(viewportBox({ offsetTop: 0, height: 420 }, true, true), { top: 0, height: 420 });
  assert.equal(viewportBox({ offsetTop: 0, height: 420 }, true, false), null);
  assert.equal(viewportBox(null, true, true), null);
});
