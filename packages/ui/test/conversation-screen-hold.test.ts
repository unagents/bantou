import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { HOLD_MS, ScreenHold } from "../composables/conversationScreenHold";

/** 会話の窓の偽物。行は 40px ずつ。keep = scrollTop の持ち方（WebKit は小数を捨てる）。 */
function fake(keep: (n: number) => number = Math.trunc) {
  const s = { top: 117, scroll: 1000, rows: 100, now: 0, extra: 0 };
  const yOf = (key: string) => (Number(key) < s.rows ? s.top + s.extra + Number(key) * 40 - s.scroll : null);
  const hold = new ScreenHold(
    {
      yOf,
      pick: (shift) => String(Math.ceil((s.scroll + Math.max(0, -shift)) / 40)),
      scrollTop: () => s.scroll,
      scrollTo: (t) => void (s.scroll = keep(t)),
    },
    () => s.now,
  );
  /** 上端が to まで、frame ごとに動く（小数の在る動き） */
  const slide = (to: number) => {
    const from = s.top;
    for (const f of [0.07, 0.21, 0.39, 0.55, 0.68, 0.79, 0.87, 0.93, 0.97, 0.99, 1]) {
      const next = from + (to - from) * f;
      const shift = next - s.top;
      s.top = next;
      s.now += 16;
      hold.moved(shift);
      hold.check();
      hold.place();
    }
    s.now += 1000;
  };
  return { s, hold, yOf, slide };
}

describe("the row being read stays on the screen while the header goes out and comes back", () => {
  for (const [name, keep] of [["integer scrollTop (WebKit)", Math.trunc], ["fractional scrollTop", (n: number) => n]] as const) {
    test(`10 round trips do not add up: ${name}`, () => {
      const { yOf, slide } = fake(keep);
      const y = yOf("30")!;
      for (let i = 0; i < 10; i++) {
        slide(0);
        assert.ok(Math.abs(yOf("30")! - y) <= 1, `in ${i}: ${yOf("30")! - y}`);
        slide(117);
        assert.ok(Math.abs(yOf("30")! - y) <= 1, `out ${i}: ${yOf("30")! - y}`);
      }
    });
  }

  test("rows above get their real height while the top moves: the row is put back", () => {
    const { s, hold, yOf } = fake();
    const y = yOf("30")!;
    s.top -= 60.5;
    hold.moved(-60.5);
    hold.place();
    s.extra = -23; // 上の行の高さが見積もりより低かった
    hold.check();
    hold.place();
    assert.ok(Math.abs(yOf("30")! - y) <= 1);
  });

  test("the rows drawn change during the move (a few px off, the scrollTop is ours): the first place is still the one kept", () => {
    const { s, hold, yOf } = fake();
    const y = yOf("30")!;
    s.top -= 10.3;
    hold.moved(-10.3);
    hold.place();
    for (let i = 0; i < 5; i++) {
      s.top -= 10.3;
      s.extra += 5;
      hold.moved(-10.3);
      hold.place();
    }
    assert.ok(Math.abs(yOf("30")! - y) <= 1);
  });

  test("the user's scroll between two moves: kept from where the user left it", () => {
    const { s, hold, yOf, slide } = fake();
    slide(0);
    hold.clear(); // 触った
    s.scroll += 200;
    const y = yOf("40")!;
    slide(117);
    assert.ok(Math.abs(yOf("40")! - y) <= 1);
  });

  test("a scroll nobody announced (momentum) during the move is not pulled back", () => {
    const { s, hold } = fake();
    s.top -= 10;
    hold.moved(-10);
    hold.place();
    s.scroll += 50;
    const at = s.scroll;
    hold.check(); // 描き直し
    hold.place();
    assert.equal(s.scroll, at);
  });

  test("something else put the conversation elsewhere after the move: the next move keeps the new place", () => {
    const { s, yOf, slide } = fake();
    slide(0);
    s.scroll += 300;
    const y = yOf("45")!;
    slide(117);
    assert.ok(Math.abs(yOf("45")! - y) <= 1);
  });

  test("after HOLD_MS nothing is moved until the top moves again", () => {
    const { s, hold } = fake();
    s.top -= 10;
    hold.moved(-10);
    hold.place();
    s.now += HOLD_MS + 1;
    s.extra = 30;
    const at = s.scroll;
    hold.place();
    assert.equal(s.scroll, at);
  });

  test("the row is gone: nothing is moved", () => {
    const { s, hold } = fake();
    s.top -= 10;
    hold.moved(-10);
    s.rows = 0;
    const at = s.scroll;
    hold.place();
    assert.equal(s.scroll, at);
  });
});
