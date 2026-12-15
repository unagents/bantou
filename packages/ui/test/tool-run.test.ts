import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rowsOf } from "../composables/conversationView";
import { groupToolRuns, runFailedOf, runRunningOf, runSummaryOf, toolShortLineOf } from "../composables/toolRun";
import type { ConversationEvent } from "../types/conversation";

let seq = 0;
const ev = (b: Record<string, unknown>): ConversationEvent => ({ seq: ++seq, at: seq, sessionId: "s", ...b }) as ConversationEvent;
const call = (id: string, name: string, input: unknown = {}) => ev({ kind: "tool_call", toolUseId: id, name, input });
const res = (id: string, isError = false) => ev({ kind: "tool_result", toolUseId: id, content: "x", isError });
const text = (t: string) => ev({ kind: "assistant_block", messageId: `m${seq}`, index: 0, block: "text", text: t });
const think = () => ev({ kind: "assistant_block", messageId: `m${seq}`, index: 0, block: "thinking", text: "hm" });
const ask = (id: string) => ev({ kind: "ask", askId: id, type: "permission", toolName: "Bash", input: {} });
const group = (events: ConversationEvent[]) => groupToolRuns(rowsOf(events));
const types = (events: ConversationEvent[]) => group(events).map((r) => r.type);

describe("groupToolRuns", () => {
  test("consecutive calls become one run; a single call too", () => {
    assert.deepEqual(types([call("a", "Bash"), call("b", "Read"), res("a"), res("b")]), ["toolrun"]);
    assert.deepEqual(types([call("c", "Bash")]), ["toolrun"]);
  });
  test("assistant text splits runs", () => {
    assert.deepEqual(types([call("a", "Bash"), text("hi"), call("b", "Bash")]), ["toolrun", "event", "toolrun"]);
  });
  test("thinking between calls is absorbed; trailing thinking stays outside", () => {
    const rows = group([call("a", "Bash"), think(), call("b", "Read"), think()]);
    assert.deepEqual(rows.map((r) => r.type), ["toolrun", "event"]);
    assert.equal((rows[0] as { items: unknown[] }).items.length, 2);
  });
  test("ask splits runs and stays visible", () => {
    assert.deepEqual(types([call("a", "Bash"), ask("k"), call("b", "Bash")]), ["toolrun", "ask", "toolrun"]);
  });
  test("key is stable when the run grows", () => {
    const a = call("a", "Bash");
    const k1 = group([a])[0]!.key;
    const k2 = group([a, call("b", "Bash")])[0]!.key;
    assert.equal(k1, k2);
  });
  test("running and failed", () => {
    const rows = group([call("a", "Bash", { command: "ls" }), call("b", "Read", { file_path: "/x/y.ts" }), res("a", true)]);
    const items = (rows[0] as { items: Parameters<typeof runFailedOf>[0] }).items;
    assert.equal(runFailedOf(items), 1);
    assert.equal(runRunningOf(items)?.call.name, "Read");
    assert.equal(toolShortLineOf(runRunningOf(items)!.call), "Read: y.ts");
  });
});

describe("runSummaryOf", () => {
  test("counts by kind in words; unknown tools generic", () => {
    const evs = [call("1", "Bash"), call("2", "Bash"), call("3", "Read"), call("4", "mcp__x__y"), call("5", "Foo"), call("6", "Task"), call("7", "Edit"), call("8", "Grep"), call("9", "WebSearch")];
    const items = (group(evs)[0] as { items: Parameters<typeof runSummaryOf>[0] }).items;
    assert.equal(
      runSummaryOf(items),
      "コマンドを 2 回実行、ファイルを 1 件読み取り、ファイルを 1 件編集、ファイルを 1 回検索、Web を 1 回調査、サブエージェントを 1 回実行、MCP ツールを 1 回使用、ツールを 1 回使用",
    );
  });
});
