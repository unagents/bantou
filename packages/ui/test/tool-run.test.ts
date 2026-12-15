import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { rowsOf, toolRowStateOf } from "../composables/conversationView";
import { groupToolRuns, runDeniedOf, runFailedOf, runInterruptedOf, runIsOpen, runToggleKeys, runRunningOf, runSummaryOf, runTaskFailedOf, toolShortLineOf } from "../composables/toolRun";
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
      "コマンド 2 回、読み取り 1 件、編集 1 件、検索 1 回、Web 1 回、サブエージェント 1 回、MCP 1 回、他のツール 1 回",
    );
  });
});

const turnEnd = (result: "success" | "error" | "interrupted", reason?: string) => ev({ kind: "turn_end", result, ...(reason ? { reason } : {}) });
const resolved = (id: string, decision: string) => ev({ kind: "ask_resolved", askId: id, decision, by: { kind: "user" } });
type Items = Parameters<typeof runFailedOf>[0];
const itemsOf = (events: ConversationEvent[]) => (group(events).find((r) => r.type === "toolrun") as { items: Items }).items;

describe("I2-1 終わった turn の動作中の印", () => {
  test("後に turn_end が在れば動作中にしない（中断）", () => {
    const items = itemsOf([call("a", "Bash"), turnEnd("interrupted")]);
    assert.equal(runRunningOf(items), null);
    assert.equal(runInterruptedOf(items), 1);
  });
  test("同じ turn の後ろに別の event が在るだけでは止めない（並列）", () => {
    const items = itemsOf([call("a", "Bash"), call("b", "Read"), res("b")]);
    assert.equal(runRunningOf(items)?.call.name, "Bash");
  });
  test("turn_end が呼び出しより前なら動作中のまま", () => {
    const items = itemsOf([turnEnd("success"), call("a", "Bash")]);
    assert.equal(runRunningOf(items)?.call.name, "Bash");
  });
});

describe("I2-2 失敗の数え方", () => {
  test("道具の error だけ失敗", () => {
    const items = itemsOf([call("a", "Bash"), res("a", true), turnEnd("success")]);
    assert.equal(runFailedOf(items), 1);
  });
  test("許可しなかった（ask_resolved deny の後の同じ道具の error）は失敗でない", () => {
    const items = itemsOf([call("a", "Bash", { command: "x" }), ask("k1"), resolved("k1", "deny"), res("a", true), turnEnd("success")]);
    assert.equal(runFailedOf(items), 0);
    assert.equal(runDeniedOf(items), 1);
  });
  test("中断（直後の turn_end が interrupted。再起動も）は失敗でない", () => {
    const items = itemsOf([call("a", "Bash"), call("b", "Bash"), res("a", true), res("b", true), turnEnd("interrupted", "restart")]);
    assert.equal(runFailedOf(items), 0);
    assert.equal(runInterruptedOf(items), 2);
  });
  test("失敗の後に別の呼び出しが続いて、後で中断した時は、失敗のまま", () => {
    const items = itemsOf([call("a", "Bash"), res("a", true), call("b", "Bash"), res("b", false), turnEnd("interrupted")]);
    assert.equal(runFailedOf(items), 1);
    assert.equal(runInterruptedOf(items), 0);
  });
  test("再起動の中断の tool_result（文「再起動で中断した」）は失敗でなく中断", () => {
    const r = ev({ kind: "tool_result", toolUseId: "a", content: "再起動で中断した", isError: true });
    const items = itemsOf([call("a", "Bash"), r]);
    assert.equal(runFailedOf(items), 0);
    assert.equal(runInterruptedOf(items), 1);
  });
  test("普通の error の後の interrupted でない turn_end は失敗のまま", () => {
    assert.equal(runFailedOf(itemsOf([call("a", "Bash"), res("a", true), turnEnd("error")])), 1);
  });
});

describe("I2-4 まとまりの開閉の key", () => {
  test("前に足されても、後ろに増えても開いたまま", () => {
    const open = new Set<string>();
    const isOpen = (k: string) => open.has(k);
    const a = call("a", "Bash");
    const b = call("b", "Bash");
    const c = call("c", "Bash");
    const first = itemsOf([a, b]);
    for (const k of runToggleKeys(first, isOpen)) open.add(k);
    assert.equal(runIsOpen(first, isOpen), true);
    assert.equal(runIsOpen(itemsOf([a, b, c]), isOpen), true);
    assert.equal(runIsOpen(itemsOf([call("z", "Bash"), a, b]), isOpen), true);
  });
  test("開いていれば閉じる key（印を持つ全部）を返す", () => {
    const open = new Set<string>();
    const items = itemsOf([call("a", "Bash"), call("b", "Bash")]);
    open.add("t:a:run");
    assert.deepEqual(runToggleKeys(items, (k) => open.has(k)), ["t:a:run"]);
  });
});

describe("I3 本物の event の並び", () => {
  const status = (state: string) => ev({ kind: "status", state });
  const context = () => ev({ kind: "context", totalTokens: 1, percentage: 41 });
  const task = (phase: string, summary?: string) => ev({ kind: "task", taskId: "tk", phase, ...(summary ? { summary } : {}) });
  const emptyThink = () => ev({ kind: "assistant_block", messageId: "m", index: 0, block: "thinking", text: "" });
  const real = () => [status("running"), emptyThink(), call("a", "Bash"), task("started", "bg"), call("b", "Read"), text("done"), turnEnd("success"), context()];
  test("status | thinking | tool | task | tool | text | turn_end | context は toolrun(2) | text", () => {
    const rows = group(real());
    assert.deepEqual(rows.map((r) => r.type), ["toolrun", "event"]);
    assert.equal((rows[0] as { items: unknown[] }).items.length, 2);
  });
  test("成功の task の終わりはまとめの中の 1 行、失敗は danger", () => {
    const rows = group([call("a", "Bash"), task("notification", "ok"), call("b", "Read"), task("notification", "failed: boom")]);
    const run = rows[0] as { tasks?: { text: string; danger: boolean }[] };
    assert.equal(rows.length, 1);
    assert.equal(run.tasks?.length, 2);
    assert.equal(run.tasks?.[1]?.danger, true);
    assert.match(run.tasks![1]!.text, /^裏の作業が失敗: /);
    assert.equal(run.tasks?.[0]?.danger, false);
  });
  test("error / interrupted の turn_end は残る。空の thinking は外す", () => {
    assert.deepEqual(types([text("a"), turnEnd("error", "x"), turnEnd("interrupted")]), ["event", "event", "event"]);
    const empty = ev({ kind: "assistant_block", messageId: "m", index: 0, block: "thinking", text: "" });
    assert.deepEqual(types([text("a"), empty]), ["event"]);
  });
  test("要約の言葉が短い", () => {
    const items = itemsOf([call("1", "Bash"), call("2", "Bash"), call("3", "Read"), call("4", "Task")]);
    assert.equal(runSummaryOf(items), "コマンド 2 回、読み取り 1 件、サブエージェント 1 回");
  });
});

describe("I8 裏の作業の失敗", () => {
  const ntask = (id: string, summary: string, taskStatus?: string) =>
    ev({ kind: "task", taskId: id, phase: "notification", summary, backgrounded: true, ...(taskStatus ? { taskStatus } : {}) });
  type R = { tasks?: { text: string; danger: boolean }[] };
  test("まとめの中の task で失敗した数を数える", () => {
    const rows = groupToolRuns(rowsOf([call("a", "Bash"), ntask("t1", "x", "failed"), ntask("t2", "ok", "completed"), ntask("t3", "y", "failed")]));
    assert.equal(runTaskFailedOf((rows[0] as unknown as { tasks: Parameters<typeof runTaskFailedOf>[0] }).tasks), 2);
    assert.equal(runTaskFailedOf(undefined), 0);
  });
  test("taskStatus が在れば、名前に エラー / fail を含んでも成功は失敗にしない", () => {
    const rows = groupToolRuns(rowsOf([call("a", "Bash"), ntask("t1", "エラー処理の fail テスト", "completed")]));
    const t = (rows[0] as R).tasks![0]!;
    assert.equal(t.danger, false);
    assert.match(t.text, /^裏の作業が終わった/);
  });
  test("stopped は 止めた と出て失敗ではない", () => {
    const rows = groupToolRuns(rowsOf([call("a", "Bash"), ntask("t1", "error", "stopped")]));
    const t = (rows[0] as R).tasks![0]!;
    assert.equal(t.danger, false);
    assert.match(t.text, /^裏の作業を止めた/);
  });
});

describe("I8 開いた一覧の状態", () => {
  const rd = (f: string) => readFileSync(new URL(`../components/conversation/${f}`, import.meta.url), "utf8");
  test("許可待ちの呼び出しは waiting（行の状態）", () => {
    const c = call("w1", "Bash", { command: "ls" });
    const a = ev({ kind: "ask", askId: "k1", type: "permission", toolName: "Bash", input: { command: "ls" } });
    const row = rowsOf([c, a]).find((r) => r.type === "tool") as { waiting?: boolean };
    assert.equal(row.waiting, true);
  });
  test("裏で動くサブエージェントは 実行中（裏）、task の notification で成功", () => {
    const c = call("sg1", "Agent", { description: "d" });
    const r = ev({ kind: "tool_result", toolUseId: "sg1", content: "x", isError: false, backgrounded: true });
    const row = rowsOf([c, r]).find((x) => x.type === "subagent") as { background?: boolean; result?: unknown };
    assert.equal(toolRowStateOf(row as never), "background");
    const n = ev({ kind: "task", taskId: "tt", toolUseId: "sg1", phase: "notification", taskStatus: "completed" });
    const row2 = rowsOf([c, r, n]).find((x) => x.type === "subagent") as never;
    assert.equal(toolRowStateOf(row2), "success");
  });
  test("ToolCall の全ての使い所が waiting を渡し、ToolCall が受ける", () => {
    assert.match(rd("ToolCall.vue"), /waiting\?: boolean/);
    for (const f of ["ToolRun.vue", "SubagentGroup.vue", "ConversationView.vue"]) {
      const src = rd(f);
      const n = (src.match(/<ToolCall/g) ?? []).length;
      assert.equal((src.match(/:waiting="/g) ?? []).length, n, f);
    }
  });
});
