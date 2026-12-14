import { test } from "node:test";
import assert from "node:assert/strict";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { publishLastMessage } from "../src/session-activity.js";
import type { AgentEvent } from "../src/agents/types.js";
import type { ConversationEvent } from "../src/conversation/types.js";

const head = (seq: number) => ({ seq, at: 1000 + seq, sessionId: "s1" });

test("1 turn: turn-started → turn-ended、lastMessage は最後の text、ready の origin", () => {
  const out: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (e) => out.push(...e), now: () => 1 });
  b.onStateChange("ready", "starting");
  b.onSessionId("s1", null);
  const evs: ConversationEvent[] = [
    { ...head(1), kind: "user_message", text: "hi", from: { kind: "desktop" }, queued: false },
    { ...head(2), kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "first" },
    { ...head(3), kind: "assistant_block", messageId: "m", index: 1, block: "text", text: "sub", parentToolUseId: "t" },
    { ...head(4), kind: "assistant_block", messageId: "m", index: 2, block: "text", text: "last" },
    { ...head(5), kind: "turn_end", result: "success" },
  ];
  for (const e of evs) b.onEvent(e);
  assert.deepEqual(out.map((e) => e.type), ["ready", "conversation", "turn-started", "turn-ended"]);
  assert.equal((out[0] as Extract<AgentEvent, { type: "ready" }>).origin, "startup");
  const ended = out[3] as Extract<AgentEvent, { type: "turn-ended" }>;
  assert.equal(ended.lastMessage, "last");
  assert.equal(ended.outcome, "complete");
  const msgs: string[] = [];
  publishLastMessage({ publishMessage: (m: { text: string }) => msgs.push(m.text) } as never, "x", out);
  assert.deepEqual(msgs, ["last"]);
  // 起こし直し（id 在り）→ resume
  b.onRestart({ attempt: 1, sessionId: "s1" });
  b.onStateChange("ready", "starting");
  assert.equal((out.at(-1) as Extract<AgentEvent, { type: "ready" }>).origin, "resume");
});

test("resumed で起こすと origin は resume", () => {
  const out: AgentEvent[] = [];
  createConversationAgentEvents({ publish: (e) => out.push(...e), resumed: true }).onStateChange("ready", "starting");
  assert.equal((out[0] as Extract<AgentEvent, { type: "ready" }>).origin, "resume");
});

test("ask → awaiting-user、確定 → awaiting-cleared", () => {
  const out: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (e) => out.push(...e) });
  b.onEvent({ ...head(1), kind: "ask", askId: "a", type: "permission", toolName: "Bash", input: {} });
  b.onEvent({ ...head(2), kind: "ask_resolved", askId: "a", decision: "allow", by: { kind: "desktop" } });
  b.onEvent({ ...head(3), kind: "ask_resolved", askId: "a", decision: "allow", by: { kind: "desktop" } });
  assert.deepEqual(out.map((e) => e.type), ["awaiting-user", "awaiting-cleared"]);
  assert.equal((out[0] as Extract<AgentEvent, { type: "awaiting-user" }>).kind, "permission");
});
