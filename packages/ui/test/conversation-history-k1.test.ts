import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { waitingSeqsOf } from "../composables/conversationInput";
import { noticeClassOf, NON_SYSTEM_LINE_CLASS } from "../composables/systemNotice";
import type { ConversationEvent } from "../types/conversation";

let seq = 0;
const ev = (body: Record<string, unknown>): ConversationEvent => ({ seq: ++seq, at: seq, sessionId: "s", ...body }) as ConversationEvent;
const um = (queued: boolean) => ev({ kind: "user_message", text: "x", from: { kind: "web" }, queued });
const unknownLine = (text: string, level = "info") => ev({ kind: "notice", level, code: "unknown_line", text });

describe("K1 tool_progress などの system でない行", () => {
  test("進み具合だけの type は出さない（hide）", () => {
    for (const t of Object.keys(NON_SYSTEM_LINE_CLASS)) assert.equal(noticeClassOf(unknownLine(t)), "hide", t);
    assert.equal(noticeClassOf(unknownLine("tool_progress")), "hide");
  });
  test("知らない type は「通知 N 件」のまとめ（group）。warn は独立、error は独立", () => {
    assert.equal(noticeClassOf(unknownLine("brand_new")), "group");
    assert.equal(noticeClassOf(unknownLine("brand_new", "warn")), "show");
    assert.equal(noticeClassOf(unknownLine("tool_progress", "error")), "show");
  });
  test("system の通知は今まで通り", () => {
    assert.equal(noticeClassOf(ev({ kind: "notice", level: "info", code: "system:api_retry", text: "" })), "show");
  });
});

describe("K1 待ちの印", () => {
  test("turn_end の後は待っていない（印が残らない）", () => {
    const a = um(true);
    const evs = [a, ev({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "答え" }), ev({ kind: "turn_end" })];
    assert.equal(waitingSeqsOf(evs).size, 0);
  });
  test("turn の途中（turn_end の前）の queued は待ち", () => {
    const old = um(true);
    const end = ev({ kind: "turn_end" });
    const cur = um(true);
    assert.deepEqual([...waitingSeqsOf([old, end, cur])], [cur.seq]);
  });
});
