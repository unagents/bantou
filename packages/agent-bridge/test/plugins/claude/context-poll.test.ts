/** context の使用量の問い合わせ（src/plugins/claude/context-poll.ts）の単体。会話を通した test は center の conversation-context-poll.test.ts。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createContextPoll, parseContextUsage } from "../../../src/plugins/claude/context-poll.ts";
import type { ControlResult } from "../../../src/plugins/claude/control-channel.ts";

test("context-poll 単体: 古い呼びの答えは捨て、timeout・exited で落ちず、unsupported で止まる", async () => {
  const pending: ((r: ControlResult) => void)[] = [];
  const got: number[] = [];
  const p = createContextPoll({ request: () => new Promise((r) => pending.push(r)), onContext: (b) => got.push(b.totalTokens) });
  p.afterTurn();
  p.afterTurn();
  pending[1]!({ ok: true, response: { totalTokens: 2, percentage: 1 } });
  pending[0]!({ ok: true, response: { totalTokens: 1, percentage: 1 } }); // 遅れて来た古い答え
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [2]);
  p.afterTurn();
  pending[2]!({ ok: false, kind: "timeout", subtype: "get_context_usage" });
  p.afterTurn();
  pending[3]!({ ok: false, kind: "exited", subtype: "get_context_usage" });
  await new Promise((r) => setImmediate(r));
  assert.equal(p.disabled, false);
  p.afterTurn();
  pending[4]!({ ok: false, kind: "unsupported", subtype: "get_context_usage" });
  await new Promise((r) => setImmediate(r));
  assert.equal(p.disabled, true);
  p.afterTurn();
  assert.equal(pending.length, 5);
  assert.equal(p.inflight, 0);
  assert.equal(parseContextUsage({ percentage: 3 }), null);
  assert.deepEqual(parseContextUsage({ totalTokens: 50, maxTokens: 100 }), { kind: "context", totalTokens: 50, percentage: 50, windowTokens: 100 });
});
