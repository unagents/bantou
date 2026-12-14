import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderMarkdown } from "../api/markdown";
import { rowsOf, ScrollFollow, VirtualRows } from "../composables/conversationView";
import type { PartialText } from "../composables/conversationStore";
import type { ConversationEvent } from "../types/conversation";

const VIEW = 600;

function events(n: number, from = 1): ConversationEvent[] {
  return Array.from({ length: n }, (_, i) => {
    const seq = from + i;
    return seq % 2
      ? ({ seq, at: seq, sessionId: "s", kind: "user_message", text: `q${seq}`, from: { kind: "web" }, queued: false } as ConversationEvent)
      : ({ seq, at: seq, sessionId: "s", kind: "assistant_block", messageId: `m${seq}`, index: 0, block: "text", text: `a${seq}` } as ConversationEvent);
  });
}

function setup(evs: ConversationEvent[]) {
  const v = new VirtualRows(50, 4);
  const f = new ScrollFollow(v);
  v.setKeys(rowsOf(evs).map((r) => r.key));
  return { v, f };
}

describe("conversation view", () => {
  test("2000 events are narrowed by the virtual window", () => {
    const { v } = setup(events(2000));
    assert.equal(v.total, 2000 * 50);
    const r = v.range(v.total - VIEW, VIEW);
    const drawn = r.end - r.start;
    assert.ok(drawn > 0 && drawn <= Math.ceil(VIEW / 50) + 1 + 8, `drawn ${drawn}`);
    assert.equal(r.end, 2000);
    assert.equal(r.padTop + drawn * 50 + r.padBottom, v.total);
  });

  test("measured heights of rows change the offsets", () => {
    const { v } = setup(events(10));
    v.measure("e3", 200);
    assert.equal(v.offsetOf(3), 2 * 50 + 200);
    assert.equal(v.total, 9 * 50 + 200);
  });

  test("follows live events while at the bottom", () => {
    let evs = events(100);
    const { v, f } = setup(evs);
    let top = f.jumpToBottom(VIEW);
    f.onScroll(top, VIEW);
    f.capture(top);
    evs = [...evs, ...events(3, 101)];
    v.setKeys(rowsOf(evs).map((r) => r.key));
    top = f.resolve(VIEW);
    assert.equal(top, v.total - VIEW);
    assert.equal(f.unseen, 0);
  });

  test("keeps the position while reading above, and counts new ones", () => {
    let evs = events(100, 50);
    const { v, f } = setup(evs);
    const top = 1000 + 17; // row 20, 17px in
    f.onScroll(top, VIEW);
    assert.equal(f.atBottom, false);
    const anchorKey = v.keyAt(v.indexAt(top));
    // live comes at the bottom, a row above is re-measured, and older ones are added above
    f.capture(top);
    evs = [...events(10, 40), ...evs, ...events(2, 150)];
    v.setKeys(rowsOf(evs).map((r) => r.key));
    const next = f.resolve(VIEW);
    assert.equal(v.keyAt(v.indexAt(next)), anchorKey);
    assert.equal(next - v.offsetOf(v.indexOfKey(anchorKey!)), 17);
    assert.equal(f.unseen, 2);
    f.capture(next);
    v.measure("e52", 300);
    const after = f.resolve(VIEW);
    assert.equal(after - v.offsetOf(v.indexOfKey(anchorKey!)), 17);
    assert.equal(f.jumpToBottom(VIEW), v.total - VIEW);
    assert.equal(f.unseen, 0);
  });

  test("raw HTML in the markdown is not rendered", () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="a()">\n\n**b**');
    assert.ok(!/<script|<img/i.test(html), html);
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("<strong>b</strong>"));
  });

  test("partials are appended and drawn as one growing row, and dropped once confirmed", () => {
    const evs = events(2);
    const partials = new Map<string, PartialText>([["m9:0", { messageId: "m9", index: 0, text: "Hel" }]]);
    let rows = rowsOf(evs, partials);
    assert.equal(rows.length, 3);
    const last = rows[2]!;
    assert.equal(last.type, "partial");
    partials.set("m9:0", { messageId: "m9", index: 0, text: "Hello **w**" });
    rows = rowsOf(evs, partials);
    assert.equal(rows[2]!.key, last.key);
    assert.ok(rows[2]!.type === "partial" && renderMarkdown(rows[2]!.partial.text).includes("<strong>w</strong>"));
    const done = [...evs, { seq: 3, at: 3, sessionId: "s", kind: "assistant_block", messageId: "m9", index: 0, block: "text", text: "Hello **w**!" } as ConversationEvent];
    rows = rowsOf(done, partials);
    assert.equal(rows.length, 3);
    assert.equal(rows[2]!.type, "event");
  });
});
