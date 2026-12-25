/**
 * 会話の event を組み立てる共通の部分（src/runtime/event-build.ts）。#198。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEventBuilder, NOTICE_TEXT_MAX } from "../../src/runtime/event-build.ts";
import { TRUNCATE_KEEP_BYTES, TRUNCATE_OVER_BYTES } from "../../src/runtime/normalize.ts";

const mk = (noticeTextMax?: number) => {
  let sid = "s-1";
  const b = createEventBuilder({ now: () => 1000, sessionId: () => sid, ...(noticeTextMax !== undefined ? { noticeTextMax } : {}) });
  return { b, setSid: (v: string) => void (sid = v) };
};

test("ev は at と、呼んだ時点の sessionId を付ける", () => {
  const { b, setSid } = mk();
  assert.deepEqual(b.ev({ kind: "status", state: "running" }), { type: "event", event: { kind: "status", state: "running", at: 1000, sessionId: "s-1" } });
  setSid("s-2");
  assert.equal(b.ev({ kind: "turn_end", result: "success" }).event.sessionId, "s-2");
});

test("toolCall: 小さい入力はそのまま、親は在る時だけ付く", () => {
  const { b } = mk();
  assert.deepEqual(b.toolCall({ toolUseId: "t1", name: "Bash", input: { command: "ls" } }).event, { kind: "tool_call", toolUseId: "t1", name: "Bash", input: { command: "ls" }, at: 1000, sessionId: "s-1" });
  assert.deepEqual(b.toolCall({ toolUseId: "t2", name: "Bash", input: {}, parentToolUseId: "p" }).event, { kind: "tool_call", toolUseId: "t2", name: "Bash", input: {}, parentToolUseId: "p", at: 1000, sessionId: "s-1" });
});

test("toolCall: 64 KiB を越える入力は先頭 16 KiB の文字列と truncated・originalBytes", () => {
  const { b } = mk();
  const big = "x".repeat(TRUNCATE_OVER_BYTES + 1);
  const e = b.toolCall({ toolUseId: "t1", name: "Write", input: big }).event;
  assert.equal(e.kind, "tool_call");
  if (e.kind !== "tool_call") return;
  assert.equal(e.input, "x".repeat(TRUNCATE_KEEP_BYTES));
  assert.equal(e.truncated, true);
  assert.equal(e.originalBytes, TRUNCATE_OVER_BYTES + 1);
});

test("toolResult: 項目は在る時だけ付き、大きい結果は切り詰める", () => {
  const { b } = mk();
  assert.deepEqual(b.toolResult({ toolUseId: "t1", content: "", isError: false }).event, { kind: "tool_result", toolUseId: "t1", content: "", isError: false, at: 1000, sessionId: "s-1" });
  assert.deepEqual(b.toolResult({ toolUseId: "t1", content: "中断した", isError: true, outcome: "interrupted", backgrounded: true, parentToolUseId: "p" }).event, {
    kind: "tool_result", toolUseId: "t1", content: "中断した", isError: true, outcome: "interrupted", backgrounded: true, parentToolUseId: "p", at: 1000, sessionId: "s-1",
  });
  const e = b.toolResult({ toolUseId: "t2", content: { output: "y".repeat(TRUNCATE_OVER_BYTES) }, isError: false }).event;
  if (e.kind !== "tool_result") return assert.fail("tool_result でない");
  assert.equal(typeof e.content, "string");
  assert.equal(Buffer.byteLength(e.content as string, "utf8"), TRUNCATE_KEEP_BYTES);
  assert.equal(e.truncated, true);
  assert.equal(typeof e.originalBytes, "number");
});

test("notice: noticeTextMax が在れば切り、無ければ切らない", () => {
  const long = "a".repeat(NOTICE_TEXT_MAX + 10);
  const cut = mk(NOTICE_TEXT_MAX).b.notice("warn", "c", long).event;
  assert.deepEqual(cut, { kind: "notice", level: "warn", code: "c", text: "a".repeat(NOTICE_TEXT_MAX), at: 1000, sessionId: "s-1" });
  const raw = mk().b.notice("info", "c", long).event;
  assert.equal(raw.kind === "notice" ? raw.text.length : -1, NOTICE_TEXT_MAX + 10);
});

test("partial: thinking は true の時だけ付く", () => {
  const { b } = mk();
  assert.deepEqual(b.partial("m", 0, "あ"), { type: "partial", partial: { kind: "partial", sessionId: "s-1", messageId: "m", index: 0, textDelta: "あ" } });
  assert.deepEqual(b.partial("m", 1, "", true), { type: "partial", partial: { kind: "partial", sessionId: "s-1", messageId: "m", index: 1, textDelta: "", thinking: true } });
});

test("event-build は package の外へ出さない（exports と runtime/index.ts に無い）", () => {
  const root = join(import.meta.dirname, "..", "..");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports: Record<string, string> };
  assert.equal(Object.entries(pkg.exports).some(([k, v]) => k.includes("event-build") || v.includes("event-build")), false);
  assert.equal(readFileSync(join(root, "src", "runtime", "index.ts"), "utf8").includes("event-build"), false);
});
