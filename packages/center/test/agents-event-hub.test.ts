import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { eventsFromHook } from "../src/agents/claude/hook-events.js";
import { createSessionActivityTracker, publishLastMessage } from "../src/session-activity.js";

const ev = (hook_event_name: string, rest: Record<string, unknown> = {}) => ({ hook_event_name, ...rest });

test("hub: 1 つの hook の event の列を 1 つのまとまりで、購読した順に配る。外した購読には届かない", () => {
  const hub = createAgentEventHub();
  const seen: string[] = [];
  hub.subscribe((s, e) => seen.push(`a:${s}:${e.map((x) => x.type).join(",")}`));
  const off = hub.subscribe((s, e) => seen.push(`b:${s}:${e.length}`));
  hub.publish("x", eventsFromHook(ev("Stop", { background_tasks: [] }), () => 1));
  off();
  hub.publish("x", eventsFromHook(ev("UserPromptSubmit", { prompt: "p" }), () => 2));
  assert.deepEqual(seen, ["a:x:turn-ended,background", "b:x:2", "a:x:turn-started"]);
});

test("eventsFromHook: idle_prompt は turn の終わりではなく idle。作業状態は待機。SessionStart は ready（起動の種類つき）+ 裏の作業 0。UserPromptSubmit の本文は user にだけ載る", () => {
  assert.deepEqual(eventsFromHook(ev("Notification", { notification_type: "idle_prompt" }), () => 5), [{ type: "idle", at: 5 }]);
  assert.deepEqual(eventsFromHook(ev("SessionStart", { source: "resume" }), () => 5), [
    { type: "ready", at: 5, origin: "resume" },
    { type: "background", at: 5, subagents: 0, tasks: 0 },
  ]);
  assert.deepEqual(eventsFromHook(ev("SessionStart", { source: "clear" }), () => 5)[0], { type: "ready", at: 5, origin: "other" });
  assert.deepEqual(eventsFromHook(ev("UserPromptSubmit", { prompt: "秘密", prompt_id: "p1" }), () => 5), [{ type: "turn-started", at: 5, user: { text: "秘密", promptId: "p1" } }]);
  assert.equal("user" in eventsFromHook(ev("PostToolUse", { prompt: "秘密" }), () => 5)[0]!, false);
});

test("idle は turn の終わりの最後の応答を流さず、作業状態だけ待機にする。ready は裏の作業を変えない（claude の変換が 0 を出す）", () => {
  const t = createSessionActivityTracker();
  const posts: unknown[] = [];
  const hub = { publishMessage: (m: unknown) => void posts.push(m) };
  const apply = (p: unknown) => {
    const e = eventsFromHook(p, () => 1);
    publishLastMessage(hub, "a", e);
    return t.applyEvents("a", e, "S1");
  };
  assert.equal(apply(ev("UserPromptSubmit")), true);
  assert.equal(apply(ev("Notification", { notification_type: "idle_prompt" })), true);
  assert.equal(t.get("a", "S1", true).activity, "idle");
  assert.equal(posts.length, 0);
  assert.equal(apply(ev("Stop", { last_assistant_message: "終わり" })), false);
  assert.equal(posts.length, 1);
});
