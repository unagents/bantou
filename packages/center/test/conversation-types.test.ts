/**
 * 会話の表示の型（src/conversation/types.ts、計画の単位 B1）の test。
 * 型の形は typecheck で、行の見分け（classifyStreamLine / parseStreamLine）は実行で確かめる。
 * 行の本文は作り物。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONVERSATION_EVENT_KINDS,
  classifyStreamLine,
  parseStreamLine,
  type ConversationEvent,
  type ConversationEventOf,
  type ConversationPage,
  type PartialEvent,
} from "../src/conversation/types.ts";

const head = { seq: 1, at: 1_700_000_000_000, sessionId: "s-1" };

test("ConversationEvent: 全 kind の event が作れ、kind で絞れる", () => {
  const from = { kind: "web", id: "c-1" };
  const events: ConversationEvent[] = [
    { ...head, kind: "user_message", text: "hi", from, queued: false, attachments: [{ id: "a-1" }] },
    { ...head, kind: "assistant_block", messageId: "m-1", index: 0, block: "text", text: "hello" },
    { ...head, kind: "assistant_block", messageId: "m-1", index: 1, block: "thinking", text: "", thinkingTokens: 12 },
    { ...head, kind: "tool_call", toolUseId: "t-1", name: "Bash", input: { command: "ls" }, parentToolUseId: "t-0" },
    { ...head, kind: "tool_result", toolUseId: "t-1", content: "ok", isError: false, truncated: true },
    { ...head, kind: "ask", askId: "q-1", type: "permission", toolName: "Bash", input: {} },
    { ...head, kind: "ask_resolved", askId: "q-1", decision: "allow", by: from },
    { ...head, kind: "task", taskId: "k-1", phase: "started" },
    { ...head, kind: "status", state: "running", model: "x" },
    { ...head, kind: "turn_end", result: "interrupted", reason: "aborted_streaming" },
    { ...head, kind: "context", totalTokens: 100, percentage: 1 },
    { ...head, kind: "divider", reason: "resession" },
    { ...head, kind: "notice", level: "error", code: "auth_required", text: "login" },
    { ...head, kind: "resync", epoch: "1700000000000-ab12" },
  ];
  assert.deepEqual(
    [...new Set(events.map((e) => e.kind))].sort(),
    [...CONVERSATION_EVENT_KINDS].sort(),
  );
  for (const e of events) {
    assert.equal(typeof e.seq, "number");
    if (e.kind === "resync") {
      const r: ConversationEventOf<"resync"> = e;
      assert.equal(typeof r.epoch, "string");
    }
  }
  // @ts-expect-error 知らない kind は event にならない
  const bad: ConversationEvent = { ...head, kind: "partial", messageId: "m", index: 0, textDelta: "x" };
  void bad;
  // @ts-expect-error seq の無い event は作れない
  const noSeq: ConversationEvent = { at: 1, sessionId: "s", kind: "divider", reason: "wake" };
  void noSeq;
});

test("PartialEvent・ConversationPage: partial は seq を持たず、頁は epoch を持つ", () => {
  const p: PartialEvent = { kind: "partial", sessionId: "s-1", messageId: "m-1", index: 0, textDelta: "he" };
  const page: ConversationPage = { events: [], oldestSeq: null, headSeq: 0, epoch: "e", hasOlder: false, truncatedBefore: false, partial: [p] };
  assert.equal("seq" in p, false);
  assert.equal(page.epoch, "e");
});

test("classifyStreamLine: 知っている type を見分ける", () => {
  const cases: [unknown, string][] = [
    [{ type: "system", subtype: "init", session_id: "s", tools: [] }, "system"],
    [{ type: "assistant", message: { id: "m", content: [{ type: "text", text: "x" }] }, parent_tool_use_id: null }, "assistant"],
    [{ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } }, "user"],
    [{ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming" }, "result"],
    [{ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "h" } } }, "stream_event"],
    [{ type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: {} } }, "control_request"],
    [{ type: "control_response", response: { subtype: "success", request_id: "c-1", response: {} } }, "control_response"],
    [{ type: "control_cancel_request", request_id: "r-1" }, "control_cancel_request"],
  ];
  for (const [line, kind] of cases) assert.equal(classifyStreamLine(line).kind, kind, JSON.stringify(line));
});

test("classifyStreamLine: 知らない type・subtype を落とさず持つ", () => {
  // 知らない subtype は system のまま（subtype は緩い文字列）
  const sys = classifyStreamLine({ type: "system", subtype: "brand_new_subtype", extra: { a: 1 } });
  assert.equal(sys.kind, "system");
  assert.deepEqual(sys.line.extra, { a: 1 });
  // 知らない control の subtype も control_request のまま
  assert.equal(classifyStreamLine({ type: "control_request", request_id: "r", request: { subtype: "future_thing" } }).kind, "control_request");
  // 知らない type は unknown で、中身はそのまま
  const unk = { type: "rate_limit_event", info: { x: 1 } };
  const u = classifyStreamLine(unk);
  assert.equal(u.kind, "unknown");
  assert.deepEqual(u.line, unk);
  // 要の field が欠けた行も unknown（投げない）
  assert.equal(classifyStreamLine({ type: "assistant" }).kind, "unknown");
  assert.equal(classifyStreamLine({ type: "result" }).kind, "unknown");
  assert.equal(classifyStreamLine({}).kind, "unknown");
  // object でない物は value に包む
  for (const v of [null, 3, "x", [1]]) {
    const r = classifyStreamLine(v);
    assert.equal(r.kind, "unknown");
    assert.deepEqual(r.line, { type: undefined, value: v });
  }
});

test("parseStreamLine: JSON の行を見分け、JSON でない行・空の行は undefined", () => {
  assert.equal(parseStreamLine('{"type":"result","subtype":"success"}\n')?.kind, "result");
  assert.equal(parseStreamLine("not json"), undefined);
  assert.equal(parseStreamLine("   "), undefined);
});
