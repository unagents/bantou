import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ExpandState,
  headLines,
  resultTextOf,
  rowsOf,
  ScrollFollow,
  subagentLineOf,
  taskProgressOf,
  toolLineOf,
  toolStateOf,
  truncationMarkOf,
  VirtualRows,
  type ConversationRow,
} from "../composables/conversationView";
import type { ConversationEvent } from "../types/conversation";

let seq = 0;
const ev = (body: Record<string, unknown>): ConversationEvent => ({ seq: ++seq, at: seq, sessionId: "s", ...body }) as ConversationEvent;
const user = (text: string) => ev({ kind: "user_message", text, from: { kind: "web" }, queued: false });
const call = (id: string, name: string, input: unknown, extra: Record<string, unknown> = {}) => ev({ kind: "tool_call", toolUseId: id, name, input, ...extra });
const result = (id: string, content: unknown, isError = false, extra: Record<string, unknown> = {}) =>
  ev({ kind: "tool_result", toolUseId: id, content, isError, ...extra });
const block = (text: string, parent?: string) => ev({ kind: "assistant_block", messageId: `m${seq}`, index: 0, block: "text", text, parentToolUseId: parent });

describe("tool rows (UI3)", () => {
  test("tool_call and its tool_result become one row with a stable key", () => {
    const c = call("tu1", "Bash", { command: "ls" });
    const before = rowsOf([user("q"), c]);
    assert.equal(before.length, 2);
    const r = result("tu1", "a\nb");
    const after = rowsOf([user("q"), c, user("next"), r]);
    assert.deepEqual(
      after.map((x) => x.type),
      ["event", "tool", "event"],
    );
    const row = after[1] as Extract<ConversationRow, { type: "tool" }>;
    assert.equal(row.key, before[1]!.key);
    assert.equal(row.key, "t:tu1");
    assert.equal(row.result, r);
  });

  test("no result yet is running; result gives success; isError gives error", () => {
    const row = rowsOf([call("tu2", "Read", { file_path: "/a" })])[0] as Extract<ConversationRow, { type: "tool" }>;
    assert.equal(row.result, undefined);
    assert.equal(toolStateOf(row.result), "running");
    assert.equal(toolStateOf({ isError: false }), "success");
    const err = rowsOf([call("tu3", "Bash", { command: "false" }), result("tu3", "boom", true)])[0] as Extract<ConversationRow, { type: "tool" }>;
    assert.equal(toolStateOf(err.result), "error");
  });

  test("a result without its call (out of the page) stays an event row", () => {
    const rows = rowsOf([result("gone", "x")]);
    assert.equal(rows[0]!.type, "event");
  });

  test("truncated marks use truncationMarkOf", () => {
    const r = result("tu4", "x", false, { truncated: true, originalBytes: 2048 });
    assert.equal(truncationMarkOf(r), "省略（元の大きさ 2.0 KiB）");
  });

  test("one-line summary: Bash, Read, Edit, unknown tool", () => {
    assert.equal(toolLineOf({ name: "Bash", input: { command: "git status\n  --short", description: "x" } }), "Bash: git status --short");
    assert.equal(toolLineOf({ name: "Read", input: { file_path: "/repo/a.ts", limit: 10 } }), "Read: /repo/a.ts");
    assert.equal(toolLineOf({ name: "Edit", input: { old_string: "a", file_path: "/repo/b.ts" } }), "Edit: /repo/b.ts");
    assert.equal(toolLineOf({ name: "mcp__x__y", input: { query: "hello", n: 1 } }), "mcp__x__y: hello");
    assert.equal(toolLineOf({ name: "mcp__x__z", input: { opts: { a: 1 } } }), 'mcp__x__z: {"a":1}');
    assert.equal(toolLineOf({ name: "Nothing", input: {} }), "Nothing");
    assert.ok(toolLineOf({ name: "Bash", input: { command: "x".repeat(500) } }).length < 200);
  });

  test("long results show the first N lines and the rest count", () => {
    const text = Array.from({ length: 50 }, (_, i) => `l${i}`).join("\n");
    const h = headLines(text, 20);
    assert.equal(h.head.split("\n").length, 20);
    assert.equal(h.rest, 30);
    assert.deepEqual(headLines("a\nb", 20), { head: "a\nb", rest: 0 });
    assert.equal(resultTextOf([{ type: "text", text: "x" }, { type: "text", text: "y" }]), "x\ny");
    assert.equal(resultTextOf("s"), "s");
  });
});

describe("subagent groups (UI3)", () => {
  test("task binds by toolUseId (task_id differs from the parent tool_use_id)", () => {
    const parent = call("toolu_P", "Agent", { description: "d", prompt: "p" });
    const t1 = ev({ kind: "task", taskId: "a81055", toolUseId: "toolu_P", phase: "started", summary: "d" });
    const t2 = ev({ kind: "task", taskId: "a81055", toolUseId: "toolu_P", phase: "notification", summary: "4" });
    const stray = ev({ kind: "task", taskId: "a81055", phase: "updated" });
    const rows = rowsOf([parent, t1, stray, t2, result("toolu_P", "4")]);
    assert.deepEqual(rows.map((r) => r.type), ["subagent", "event"]);
    const g = rows[0] as Extract<ConversationRow, { type: "subagent" }>;
    assert.deepEqual(g.tasks, [t1, t2]);
  });

  test("children with parentToolUseId gather under the parent call", () => {
    const parent = call("ag1", "Task", { description: "調べる", prompt: "..." });
    const c1 = block("child says", "ag1");
    const c2 = call("cc1", "Read", { file_path: "/x" }, { parentToolUseId: "ag1" });
    const c3 = result("cc1", "body", false, { parentToolUseId: "ag1" });
    const task = ev({ kind: "task", taskId: "ag1", phase: "updated", summary: "半分" });
    const pr = result("ag1", "done");
    const rows = rowsOf([user("q"), parent, c1, c2, c3, task, block("top"), pr]);
    assert.deepEqual(
      rows.map((r) => r.type),
      ["event", "subagent", "event"],
    );
    const g = rows[1] as Extract<ConversationRow, { type: "subagent" }>;
    assert.equal(g.key, "t:ag1");
    assert.equal(g.result, pr);
    assert.deepEqual(
      g.children.map((r) => r.key),
      [`e${c1.seq}`, "t:cc1"],
    );
    assert.equal((g.children[1] as Extract<ConversationRow, { type: "tool" }>).result, c3);
    assert.equal(subagentLineOf(g), "subagent: 調べる（2 件）");
    assert.deepEqual(g.tasks, [task]);
    assert.equal(taskProgressOf(g.tasks), "updated: 半分");
  });

  test("an unknown tool with children is also a group; nested groups nest", () => {
    const rows = rowsOf([call("p", "Custom", { x: "do" }), call("q", "Agent", { description: "inner" }, { parentToolUseId: "p" }), block("deep", "q")]);
    const g = rows[0] as Extract<ConversationRow, { type: "subagent" }>;
    assert.equal(g.type, "subagent");
    const inner = g.children[0] as Extract<ConversationRow, { type: "subagent" }>;
    assert.equal(inner.type, "subagent");
    assert.equal(inner.children.length, 1);
  });

  test("children whose parent is outside the page stay at the top level", () => {
    const rows = rowsOf([block("orphan", "missing")]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.type, "event");
  });
});

describe("expand state and position (UI3)", () => {
  test("open state is remembered per session", () => {
    const x = new ExpandState();
    x.toggle("a", "t:1");
    assert.equal(x.isOpen("a", "t:1"), true);
    assert.equal(x.isOpen("b", "t:1"), false);
    x.toggle("a", "t:1");
    assert.equal(x.isOpen("a", "t:1"), false);
  });

  test("opening a row above the viewed row does not move the viewed row", () => {
    const evs: ConversationEvent[] = [];
    for (let i = 0; i < 40; i++) evs.push(call(`k${i}`, "Bash", { command: `c${i}` }), result(`k${i}`, "ok"));
    const rows = rowsOf(evs);
    assert.equal(rows.length, 40);
    const v = new VirtualRows(50, 4);
    const f = new ScrollFollow(v);
    v.setKeys(rows.map((r) => r.key));
    const view = 300;
    const top = 20 * 50 + 10; // 行 20 の 10px 下を見ている
    f.onScroll(top, view);
    assert.equal(f.atBottom, false);
    // 行 5 を開いて高さが 50 → 400、その後 行 20 自身も開いて 50 → 300
    f.capture(top);
    v.measure("t:k5", 400);
    const next = f.resolve(view);
    assert.equal(next - v.offsetOf(v.indexOfKey("t:k20")), 10);
    f.capture(next);
    v.measure("t:k20", 300);
    const again = f.resolve(view);
    assert.equal(again, next);
  });
});
