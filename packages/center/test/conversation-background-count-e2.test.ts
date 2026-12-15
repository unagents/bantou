/**
 * E2-3: subagent・background の task の数を、会話の道でも一覧の印と帯に出す。
 * task の started / notification を id の対で数え、subagent（Task・Agent の tool_use に結び付く task）と background を分ける。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import type { AgentEvent } from "../src/agents/types.js";
import type { ConversationEvent } from "../src/conversation/types.js";

let seq = 0;
const head = () => ({ seq: ++seq, at: 10000 + seq, sessionId: "s1" });
const mk = () => {
  const out: AgentEvent[] = [];
  const tracker = createSessionActivityTracker();
  const startedAt = "2026-01-01T00:00:00.000Z";
  const b = createConversationAgentEvents({ publish: (e) => { out.push(...e); tracker.applyEvents("p", e, startedAt); }, now: () => 10000 + ++seq });
  const view = () => tracker.get("p", startedAt, true);
  const ev = (e: Omit<ConversationEvent, "seq" | "at" | "sessionId">) => b.onEvent({ ...head(), ...e } as ConversationEvent);
  return { b, out, view, ev };
};
const call = (id: string, name: string) => ({ kind: "tool_call" as const, toolUseId: id, name, input: {} });
const task = (taskId: string, phase: "started" | "updated" | "notification", toolUseId?: string) => ({ kind: "task" as const, taskId, phase, ...(toolUseId ? { toolUseId } : {}) });

test("background の task: 同じ id の重なりで増えず、終わりで減り、知らない id の終わりで負にならない", () => {
  const t = mk();
  t.b.onStateChange("ready", "starting");
  t.ev(task("a", "started"));
  t.ev(task("a", "started"));
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 1 });
  t.ev(task("b", "started"));
  t.ev(task("a", "updated"));
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 2 });
  t.ev(task("a", "notification"));
  t.ev(task("a", "notification"));
  t.ev(task("zzz", "notification"));
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 1 });
  assert.equal(t.view().backgroundKnown, true);
});

test("subagent（Task・Agent の tool_use に結び付く task）は subagents に数える", () => {
  const t = mk();
  t.b.onStateChange("ready", "starting");
  t.ev(call("tu1", "Agent"));
  t.ev(call("tu2", "Bash"));
  t.ev(task("s1", "started", "tu1"));
  t.ev(task("bg", "started", "tu2"));
  assert.deepEqual(t.view().background, { subagents: 1, tasks: 1 });
  assert.equal(t.view().backgroundKnown, true);
  t.ev(task("s1", "notification", "tu1"));
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 1 });
});

test("turn が終わっても数は残り、作業状態は idle（今の端末の道と同じ）", () => {
  const t = mk();
  t.b.onStateChange("ready", "starting");
  t.ev({ kind: "user_message", text: "go", from: { kind: "desktop" }, queued: false });
  t.ev(call("tu1", "Task"));
  t.ev(task("s1", "started", "tu1"));
  assert.equal(t.view().activity, "working");
  t.ev({ kind: "turn_end", result: "success" });
  assert.equal(t.view().activity, "idle");
  assert.deepEqual(t.view().background, { subagents: 1, tasks: 0 });
});

test("process が替わったら（起こし直し）数は 0", () => {
  const t = mk();
  t.b.onStateChange("ready", "starting");
  t.ev(task("a", "started"));
  t.ev(call("tu1", "Agent"));
  t.ev(task("s1", "started", "tu1"));
  assert.deepEqual(t.view().background, { subagents: 1, tasks: 1 });
  t.b.onRestart({ attempt: 1, sessionId: "s1" });
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 0 });
  t.ev(task("a", "notification"));
  assert.deepEqual(t.view().background, { subagents: 0, tasks: 0 });
});
