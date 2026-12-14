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

describe("R36 M4 基準の行が消えた時", () => {
  const seqSetup = (seqs: number[]) => {
    const v = new VirtualRows(50, 4);
    v.setKeys(seqs.map((s) => `e${s}`));
    const f = new ScrollFollow(v, (k) => (k.startsWith("e") ? Number(k.slice(1)) : undefined));
    return { v, f };
  };

  test("上を読んでいた: 残っている行の中で seq が一番近い行へ置き、先頭へ飛ばない。古い頁は利用者が scroll するまで取らない", () => {
    const { v, f } = seqSetup(Array.from({ length: 100 }, (_, i) => i + 1));
    f.onScroll(50 * 30, 600, true); // e31 を見ている
    assert.equal(f.atBottom, false);
    f.capture(50 * 30 + 10);
    // resync: 手元を捨てて e40..e100 だけになる（e31 は消えた）
    v.setKeys(Array.from({ length: 61 }, (_, i) => `e${i + 40}`));
    const top = f.resolve(600);
    assert.equal(top, v.offsetOf(0)); // 一番近いのは e40
    assert.equal(f.holdOlder, true);
    // 置き直しの scroll（利用者でない）では解かない
    f.onScroll(top, 600, false);
    assert.equal(f.holdOlder, true);
    f.onScroll(top, 600, true);
    assert.equal(f.holdOlder, false);
  });

  test("上を読んでいた: 中ほどの行が消えたら、その前後で一番近い行", () => {
    const { v, f } = seqSetup([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180]);
    f.onScroll(50 * 5, 300, true); // e60
    f.capture(50 * 5);
    v.setKeys([10, 20, 30, 40, 50, 58, 75, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180].map((s) => `e${s}`));
    assert.equal(f.resolve(300), v.offsetOf(5)); // e58
  });

  test("seq を持つ行が無ければ一番下。付いて行く状態なら一番下", () => {
    const { v, f } = seqSetup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    f.onScroll(100, 300, true);
    f.capture(100);
    v.setKeys(Array.from({ length: 20 }, (_, i) => `x${i}`));
    assert.equal(f.resolve(300), v.total - 300);
    const g = seqSetup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    g.f.capture(g.v.total - 300);
    g.v.setKeys([20, 21, 22, 23, 24, 25, 26, 27].map((s) => `e${s}`));
    assert.equal(g.f.resolve(300), g.v.total - 300);
  });
});
