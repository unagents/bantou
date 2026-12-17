import assert from "node:assert/strict";
import { test } from "node:test";
import { fallbackReply } from "../src/conversation/codex-app-server-driver.js";
import { askReplyToCodex, codexRequestToAsk, createCodexNormalizer, LEGACY_APPROVAL_METHODS } from "../src/conversation/codex-normalize.js";
import { TRUNCATE_KEEP_BYTES, type NormalizedOutput } from "../src/conversation/normalize.js";

// 通知の列は作り物（形は codex app-server 0.177.4 の v2 の通知に合わせる）
const strip = (out: NormalizedOutput[]) =>
  out.map((o) => {
    if (o.type === "partial") return o;
    const { at: _a, sessionId: _s, ...rest } = o.event;
    return rest;
  });
const mk = () => createCodexNormalizer({ sessionId: "thr-1", now: () => 1 });
const run = (n: ReturnType<typeof mk>, list: { method: string; params?: unknown }[]) => strip(list.flatMap((x) => n.push(x)));

test("1 turn の通知の列 → 期待の event 列", () => {
  const n = mk();
  const out = run(n, [
    { method: "thread/started", params: { thread: { id: "thr-1" } } },
    { method: "turn/started", params: { threadId: "thr-1", turn: { id: "t1", status: "inProgress" } } },
    { method: "item/completed", params: { item: { type: "userMessage", id: "u1", content: [] } } },
    { method: "item/completed", params: { item: { type: "reasoning", id: "r1", summary: ["考えの要約"], content: ["本文は出さない"] } } },
    { method: "item/started", params: { item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/w", status: "inProgress" } } },
    { method: "item/completed", params: { item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/w", status: "completed", aggregatedOutput: "a\nb\n", exitCode: 0, processId: null, source: "agent", commandActions: [], durationMs: 3, pluginId: null, scriptPath: null } } },
    { method: "item/completed", params: { item: { type: "fileChange", id: "f1", status: "completed", changes: [{ path: "/w/a.txt", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-a\n+b\n" }] } } },
    { method: "item/completed", params: { item: { type: "mcpToolCall", id: "m1", server: "srv", tool: "get", status: "completed", arguments: { k: 1 }, result: { content: [] } } } },
    { method: "item/completed", params: { item: { type: "webSearch", id: "w1", query: "q" } } },
    { method: "item/completed", params: { item: { type: "plan", id: "p1", text: "1. やる" } } },
    { method: "item/completed", params: { item: { type: "agentMessage", id: "a1", text: "終わり" } } },
    { method: "thread/tokenUsage/updated", params: { threadId: "t1", turnId: "u1", tokenUsage: { total: { totalTokens: 5000, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }, last: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }, modelContextWindow: 200000 } } },
    { method: "turn/completed", params: { turn: { id: "t1", status: "completed" } } },
  ]);
  assert.deepEqual(out, [
    { kind: "status", state: "running" },
    { kind: "assistant_block", messageId: "r1", index: 0, block: "thinking", text: "考えの要約" },
    { kind: "tool_call", toolUseId: "c1", name: "Bash", input: { command: "ls", cwd: "/w" } },
    { kind: "tool_result", toolUseId: "c1", content: { output: "a\nb\n", exitCode: 0 }, isError: false },
    { kind: "tool_call", toolUseId: "f1", name: "Edit", input: { changes: [{ path: "/w/a.txt", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-a\n+b\n" }] } },
    { kind: "tool_result", toolUseId: "f1", content: { status: "completed" }, isError: false },
    { kind: "tool_call", toolUseId: "m1", name: "mcp__srv__get", input: { k: 1 } },
    { kind: "tool_result", toolUseId: "m1", content: { content: [] }, isError: false },
    { kind: "tool_call", toolUseId: "w1", name: "WebSearch", input: { query: "q" } },
    { kind: "tool_result", toolUseId: "w1", content: "", isError: false },
    { kind: "notice", level: "info", code: "plan", text: "1. やる" },
    { kind: "assistant_block", messageId: "a1", index: 0, block: "text", text: "終わり" },
    { kind: "context", totalTokens: 5000, percentage: 2.5, windowTokens: 200000 },
    { kind: "turn_end", result: "success" },
  ]);
});

test("commandExecution の started → completed は 1 つの tool_call と tool_result の対。非 0 の exit は isError、大きい出力は切り詰め", () => {
  const n = mk();
  const big = "x".repeat(70 * 1024);
  const out = run(n, [
    { method: "item/started", params: { item: { type: "commandExecution", id: "c9", command: "make", cwd: "/w" } } },
    { method: "item/completed", params: { item: { type: "commandExecution", id: "c9", command: "make", cwd: "/w", status: "failed", aggregatedOutput: big, exitCode: 2 } } },
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { kind: "tool_call", toolUseId: "c9", name: "Bash", input: { command: "make", cwd: "/w" } });
  const r = out[1] as { kind: string; toolUseId: string; isError: boolean; truncated?: boolean; originalBytes?: number; content: unknown };
  assert.equal(r.kind, "tool_result");
  assert.equal(r.toolUseId, "c9");
  assert.equal(r.isError, true);
  assert.equal(r.truncated, true);
  assert.ok((r.originalBytes ?? 0) > 70 * 1024);
  assert.ok(typeof r.content === "string" && Buffer.byteLength(r.content) <= TRUNCATE_KEEP_BYTES + 16);
});

test("agentMessage の delta → partial（messageId = itemId）。completed で partial は消える", () => {
  const n = mk();
  const out = run(n, [
    { method: "item/agentMessage/delta", params: { itemId: "a1", delta: "こん" } },
    { method: "item/agentMessage/delta", params: { itemId: "a1", delta: "にちは" } },
  ]);
  assert.deepEqual(out, [
    { type: "partial", partial: { kind: "partial", sessionId: "thr-1", messageId: "a1", index: 0, textDelta: "こん" } },
    { type: "partial", partial: { kind: "partial", sessionId: "thr-1", messageId: "a1", index: 0, textDelta: "にちは" } },
  ]);
  assert.deepEqual(n.partials(), [{ kind: "partial", sessionId: "thr-1", messageId: "a1", index: 0, textDelta: "こんにちは" }]);
  n.push({ method: "item/completed", params: { item: { type: "agentMessage", id: "a1", text: "こんにちは" } } });
  assert.deepEqual(n.partials(), []);
});

test("error unauthorized → notice auth_required。他の error・account/updated・turn の中断と失敗", () => {
  const n = mk();
  const out = run(n, [
    { method: "error", params: { error: { message: "401 Unauthorized", codexErrorInfo: "unauthorized", additionalDetails: null, misalignment: null }, willRetry: false, threadId: "t1", turnId: "u1" } },
    { method: "error", params: { error: { message: "stream 切れ", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: null, misalignment: null }, willRetry: true, threadId: "t1", turnId: "u1" } },
    { method: "account/updated", params: { authMode: "chatgpt" } },
    { method: "turn/completed", params: { turn: { id: "t1", status: "interrupted" } } },
    { method: "turn/completed", params: { turn: { id: "t2", status: "failed", error: { message: "落ちた" } } } },
  ]);
  assert.deepEqual(out, [
    { kind: "notice", level: "error", code: "auth_required", text: "401 Unauthorized" },
    { kind: "notice", level: "warn", code: "codex_error", text: "stream 切れ" },
    { kind: "notice", level: "info", code: "account_updated", text: "account: chatgpt" },
    { kind: "turn_end", result: "interrupted" },
    { kind: "turn_end", result: "error", reason: "落ちた" },
  ]);
});

test("無効な API key・ログイン無し（codex 0.174.0 の実物の形 = HTTP 401）: やり直しの間は warn、やり直さない error で auth_required。401 でない物は codex_error のまま", () => {
  const n = mk();
  const err = (info: unknown, willRetry: boolean, message: string) => ({ method: "error", params: { error: { message, codexErrorInfo: info, additionalDetails: null }, willRetry, threadId: "t1", turnId: "u1" } });
  const out = run(n, [
    err({ responseStreamDisconnected: { httpStatusCode: 401 } }, true, "Reconnecting... 5/5"),
    err({ httpConnectionFailed: { httpStatusCode: 401 } }, false, "unexpected status 401 Unauthorized"),
    err({ httpConnectionFailed: { httpStatusCode: 500 } }, false, "500"),
    err({ httpConnectionFailed: { httpStatusCode: null } }, false, "切れた"),
  ]);
  assert.deepEqual(out.map((o) => (o as { code?: string }).code), ["codex_error", "auth_required", "codex_error", "codex_error"]);
  assert.deepEqual(out.map((o) => (o as { level?: string }).level), ["warn", "error", "error", "error"]);
});

test("未知の通知 → notice info（method の名前だけ。params は出さない）。既知で表示に要らない物は出さない", () => {
  const n = mk();
  const out = run(n, [
    { method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "x" } },
    { method: "future/thing", params: { a: "y".repeat(2000), configPath: "/home/u/.codex/config.toml", authMode: "apikey" } },
    { method: "item/completed", params: { item: { id: "i9", type: "futureItem", secret: "/home/u/.codex/auth.json" } } },
  ]);
  assert.equal(out.length, 2);
  const e = out[0] as { kind: string; level: string; code: string; text: string };
  assert.equal(e.kind, "notice");
  assert.equal(e.level, "info");
  assert.equal(e.code, "unknown_notification");
  assert.equal(e.text, "future/thing");
  const i = out[1] as { code: string; text: string };
  assert.equal(i.code, "unknown_item");
  assert.equal(i.text, "item futureItem");
});

test("許可の request → ask の中身", () => {
  assert.deepEqual(codexRequestToAsk("item/commandExecution/requestApproval", { threadId: "thr-1", turnId: "t1", itemId: "c1", command: "rm -r x", cwd: "/w", reason: "消す" }), {
    type: "permission",
    toolName: "Bash",
    input: { command: "rm -r x", cwd: "/w", itemId: "c1" },
    description: "消す",
  });
  assert.deepEqual(codexRequestToAsk("item/fileChange/requestApproval", { itemId: "f1", grantRoot: "/w" }), {
    type: "permission",
    toolName: "Edit",
    input: { itemId: "f1", grantRoot: "/w" },
  });
  assert.deepEqual(codexRequestToAsk("item/permissions/requestApproval", { itemId: "p1", reason: "net", permissions: { network: { enabled: true } } }), {
    type: "permission",
    toolName: "Permissions",
    input: { itemId: "p1", permissions: { network: { enabled: true } } },
    description: "net",
  });
  const questions = [{ id: "q1", header: "色", question: "どの色？", options: [{ label: "赤" }] }];
  assert.deepEqual(codexRequestToAsk("item/tool/requestUserInput", { itemId: "i1", questions }), {
    type: "question",
    toolName: "AskUserQuestion",
    input: { itemId: "i1", questions },
  });
  assert.equal(codexRequestToAsk("execCommandApproval", {}), undefined);
  assert.equal(codexRequestToAsk("unknown/req", {}), undefined);
});

test("broker の返事 → codex の decision（allow → accept、remember → acceptForSession、deny → decline、取り消し → cancel）", () => {
  for (const m of ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]) {
    assert.deepEqual(askReplyToCodex(m, { decision: "allow" }), { decision: "accept" });
    assert.deepEqual(askReplyToCodex(m, { decision: "allow", remember: true }), { decision: "acceptForSession" });
    assert.deepEqual(askReplyToCodex(m, { decision: "deny", message: "だめ" }), { decision: "decline" });
    assert.deepEqual(askReplyToCodex(m, undefined), { decision: "cancel" });
  }
  const perm = { permissions: { network: { enabled: true } } };
  assert.deepEqual(askReplyToCodex("item/permissions/requestApproval", { decision: "allow" }, perm), { permissions: perm.permissions, scope: "turn" });
  assert.deepEqual(askReplyToCodex("item/permissions/requestApproval", { decision: "allow", remember: true }, perm), { permissions: perm.permissions, scope: "session" });
  assert.deepEqual(askReplyToCodex("item/permissions/requestApproval", { decision: "deny" }, perm), { permissions: {}, scope: "turn" });
  const q = { questions: [{ id: "q1", question: "どの色？" }] };
  assert.deepEqual(askReplyToCodex("item/tool/requestUserInput", { decision: "answer", answers: { "どの色？": "赤" } }, q), { answers: { q1: { answers: ["赤"] } } });
  assert.deepEqual(askReplyToCodex("item/tool/requestUserInput", { decision: "answer", answers: { "どの色？": ["赤", "青"] } }, q), { answers: { q1: { answers: ["赤", "青"] } } });
  assert.deepEqual(askReplyToCodex("item/tool/requestUserInput", undefined, q), { answers: {} });
});

test("古い形（applyPatchApproval・execCommandApproval）は拒否を返す（写しも driver の fallbackReply も）", () => {
  for (const m of LEGACY_APPROVAL_METHODS) {
    assert.deepEqual(askReplyToCodex(m, { decision: "allow" }), { decision: "denied" });
    assert.deepEqual(fallbackReply(m, "no handler"), { result: { decision: "denied" } });
  }
  assert.deepEqual(fallbackReply("item/commandExecution/requestApproval", "x"), { result: { decision: "decline" } });
});
