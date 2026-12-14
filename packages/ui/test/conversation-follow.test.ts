import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ScrollFollow, VirtualRows } from "../composables/conversationView";

function setup(n = 100) {
  const v = new VirtualRows(50, 4);
  v.setKeys(Array.from({ length: n }, (_, i) => `k${i}`));
  return { v, f: new ScrollFollow(v) };
}

describe("scroll follow state", () => {
  test("a user scroll up leaves follow", () => {
    const { v, f } = setup();
    f.onScroll(v.total - 600 - 300, 600, true);
    assert.equal(f.atBottom, false);
  });

  test("a programmatic / anchoring scroll away from the bottom does not leave follow", () => {
    const { v, f } = setup();
    f.onScroll(v.total - 904 - 358, 904, false); // 窓が伸びて古い一番下が上に見える
    assert.equal(f.atBottom, true);
    f.onScroll(100, 500, false);
    assert.equal(f.atBottom, true);
  });

  test("reaching the bottom by any means follows again", () => {
    const { v, f } = setup();
    f.onScroll(0, 600, true);
    assert.equal(f.atBottom, false);
    f.onScroll(v.total - 600, 600, false);
    assert.equal(f.atBottom, true);
  });

  test("a viewport resize while following puts it at the new bottom", () => {
    const { v, f } = setup();
    // 844 → 500 (keyboard)
    f.capture(v.total - 844);
    assert.equal(f.resolve(500), v.total - 500);
    // 500 → 844
    f.capture(v.total - 500);
    assert.equal(f.resolve(844), v.total - 844);
  });

  test("a viewport resize while reading above keeps the anchor row", () => {
    const { v, f } = setup();
    const top = 1000 + 13;
    f.onScroll(top, 844, true);
    assert.equal(f.atBottom, false);
    f.capture(top);
    assert.equal(f.resolve(500), top);
    f.capture(top);
    v.measure("k3", 120); // 上の行の高さが変わっても見ている行は動かない
    assert.equal(f.resolve(844), top + 70);
  });
});
