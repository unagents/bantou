import { test } from "node:test";
import assert from "node:assert/strict";
import type { RunResult } from "@agent-hand/bantou-agent-bridge/runtime";
import { interpretClaudeResult } from "../../server/worker/result";
import { WORKER_SCHEMA, WORKER_SCHEMA_JSON } from "../../shared/utils/worker-schema";

const ok = (structuredOutput: unknown, sessionId = "sess-1"): { r: RunResult; sid: string } => ({ r: { outcome: "ok", providerSessionId: sessionId, finalText: "", ...(structuredOutput !== undefined ? { structuredOutput } : {}), durationMs: 1 } as RunResult, sid: sessionId });
const interpretResult = (x: { r: RunResult; sid: string }) => interpretClaudeResult(x.r, x.sid);
const ng = (detail: string, timedOut = false): { r: RunResult; sid: string } => ({ r: { outcome: "error", timedOut, error: { code: timedOut ? "timed_out" : "crashed", message: detail } } as RunResult, sid: "sess-1" });

test("schema: lastType / status / content が全部必須で、それ以外は持てない", () => {
  assert.deepEqual([...WORKER_SCHEMA.required].sort(), ["content", "lastType", "status"]);
  assert.deepEqual(WORKER_SCHEMA.properties.lastType.enum, ["message", "report"]);
  assert.deepEqual(WORKER_SCHEMA.properties.status.enum, ["ask", "request_approve", "success", "failed"]);
  assert.equal(WORKER_SCHEMA.properties.content.type, "string");
  assert.equal(WORKER_SCHEMA.additionalProperties, false);
  assert.deepEqual(JSON.parse(WORKER_SCHEMA_JSON), JSON.parse(JSON.stringify(WORKER_SCHEMA)));
});

test("interpretClaudeResult: message（ask / request_approve）は session-id を最後の result から取って付ける", () => {
  assert.deepEqual(interpretResult(ok({ lastType: "message", status: "ask", content: "どちら？" }, "s-77")), {
    "session-id": "s-77",
    status: "ask",
    content: "どちら？",
  });
  assert.deepEqual(interpretResult(ok({ lastType: "message", status: "request_approve", content: "push してよい？" })), {
    "session-id": "sess-1",
    status: "request_approve",
    content: "push してよい？",
  });
});

test("interpretClaudeResult: report（success / failed）は session-id を付けない", () => {
  const s = interpretResult(ok({ lastType: "report", status: "success", content: "完了" }));
  assert.deepEqual(s, { status: "success", content: "完了" });
  assert.ok(!("session-id" in s));
  const f = interpretResult(ok({ lastType: "report", status: "failed", content: "失敗" }));
  assert.deepEqual(f, { status: "failed", content: "失敗" });
  assert.ok(!("session-id" in f));
});

test("interpretClaudeResult: process が落ちた（最後の出力が無い）時は failed を付ける", () => {
  const r = interpretResult(ng("終了コード 1"));
  assert.equal(r.status, "failed");
  assert.match(r.content, /終了コード 1/);
  assert.ok(!("session-id" in r));
  const t = interpretResult(ng("タイムアウト (1000ms)", true));
  assert.equal(t.status, "failed");
  assert.match(t.content, /タイムアウト/);
});

test("interpretClaudeResult: structured_output が無い・形が不正・組が不正なら failed", () => {
  for (const bad of [
    undefined,
    null,
    "text",
    [],
    { lastType: "message", status: "ask" },
    { lastType: "message", status: "ask", content: 1 },
    { lastType: "message", status: "success", content: "x" },
    { lastType: "report", status: "ask", content: "x" },
    { lastType: "report", status: "request_approve", content: "x" },
    { lastType: "other", status: "success", content: "x" },
    { status: "success", content: "x" },
  ]) {
    const r = interpretResult(ok(bad));
    assert.equal(r.status, "failed", JSON.stringify(bad));
    assert.ok(!("session-id" in r));
  }
});
