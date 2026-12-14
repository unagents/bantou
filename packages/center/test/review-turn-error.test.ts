/**
 * review の turn が error（usage-limit 等）で終わった時、その種類が利用者に見える事（会話の道）。
 * 会話の道の橋（conversation/agent-events.ts）は turn-ended に errorClass を付けず、lastError へ出す道も無い（turnErrorText は使われていない）。
 * 直しは sessions / remote-control / agent-events に跨るので todo にした。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import type { AgentEvent } from "../src/agents/types.js";

test("会話の道: turn が usage-limit の error で終わると、turn-ended に errorClass: usage-limit が付く", { todo: "会話の道に turn の error の種類を利用者へ出す道が無い（端末の道の lastError 経路は E2-3c3 で消えた）" }, () => {
  const seen: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (evs: AgentEvent[]) => void seen.push(...evs) });
  b.onEvent({ kind: "turn_end", result: "error", reason: "usage_limit_exceeded", at: 1 } as never);
  const ended = seen.find((e) => e.type === "turn-ended") as { errorClass?: string } | undefined;
  assert.equal(ended?.errorClass, "usage-limit");
});
