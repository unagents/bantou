import assert from "node:assert/strict";
import { test } from "node:test";
import { createRowResize } from "../composables/conversationRowResize";

function fakeObserver() {
  const watched = new Set<Element>();
  let fire: (entries: { target: Element }[]) => void = () => {};
  return {
    watched,
    fire: (els: Element[]) => fire(els.map((target) => ({ target }))),
    make: (cb: (entries: readonly { target: Element }[]) => void) => {
      fire = cb as typeof fire;
      return { observe: (el: Element) => watched.add(el), unobserve: (el: Element) => watched.delete(el), disconnect: () => watched.clear() };
    },
  };
}
const el = (h: number) => ({ offsetHeight: h }) as unknown as Element;

test("R36 M2 子の部品の中だけで高さが変わった行を測り直し、1 回だけ位置を直す", () => {
  const o = fakeObserver();
  const heights = new Map<string, number>();
  let changed = 0;
  const r = createRowResize(o.make, (k, h) => {
    if (heights.get(k) === h) return false;
    heights.set(k, h);
    return true;
  }, () => changed++);
  const a = el(40);
  const b = el(60);
  r.track("a", a);
  r.track("b", b);
  r.track("a", a); // 描き直しで同じ要素がまた来ても重ねて見ない
  assert.equal(o.watched.size, 2);
  o.fire([a, b]);
  assert.equal(changed, 1);
  assert.deepEqual([...heights], [["a", 40], ["b", 60]]);
  // 理由の欄が開いて a だけ高くなる
  (a as unknown as { offsetHeight: number }).offsetHeight = 120;
  o.fire([a]);
  assert.equal(changed, 2);
  assert.equal(heights.get("a"), 120);
  // 高さが変わらない通知では直さない
  o.fire([b]);
  assert.equal(changed, 2);
});

test("R36 M2 外れた行（描かなくなった行）は見るのをやめる", () => {
  const o = fakeObserver();
  const r = createRowResize(o.make, () => true, () => {});
  const a = el(10);
  r.track("a", a);
  r.track("a", null);
  assert.equal(o.watched.size, 0);
  assert.equal(r.size, 0);
  // 同じ key で別の要素に替わったら古い方を外す
  const a2 = el(10);
  r.track("a", a);
  r.track("a", a2);
  assert.deepEqual([...o.watched], [a2]);
});
