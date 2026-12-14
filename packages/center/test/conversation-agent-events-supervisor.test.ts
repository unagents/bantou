/**
 * B15 の橋を偽の claude（fixtures/fake-claude-supervisor.mjs）と supervisor で 1 turn 回して確かめる。
 * sessions.ts の結線（hub の購読 → bridge.onEvent、supervisor の状態 → bridge）と同じ形で繋ぎ、
 * daemon の購読者（activityTracker.applyEvents と publishLastMessage）まで流す。本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createSessionActivityTracker, publishLastMessage } from "../src/session-activity.js";
import type { AgentEvent } from "../src/agents/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-agent-events-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops) await s();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("偽の claude で 1 turn: 橋 → applyEvents で working → idle、publishLastMessage は最後の text", async () => {
  const name = "sess";
  const startedAt = new Date().toISOString();
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  const tracker = createSessionActivityTracker();
  const activities: string[] = [];
  const messages: string[] = [];
  const published: AgentEvent[] = [];
  // daemon.ts の agentEvents の購読者と同じ 2 つ
  const onAgentEvents = (n: string, evs: AgentEvent[]) => {
    published.push(...evs);
    if (tracker.applyEvents(n, evs, startedAt)) activities.push(tracker.get(n, startedAt, true).activity);
    publishLastMessage({ publishMessage: (m: { text: string }) => messages.push(m.text) } as never, n, evs);
  };
  const bridge = createConversationAgentEvents({ publish: (evs) => onAgentEvents(name, evs) });
  const unsub = hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => {
    if (item.kind !== "partial") bridge.onEvent(item);
  });
  stops.push(unsub);
  const s = createConversationSupervisor({
    session: name,
    guard,
    hub,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env },
    firstMessage: { text: "hello" },
    onStateChange: (st, prev) => bridge.onStateChange(st, prev),
    onRestart: (info) => bridge.onRestart(info),
    onSessionId: (id, prev) => bridge.onSessionId(id, prev),
  });
  stops.push(() => s.stop());
  assert.deepEqual(await s.start(), { ok: true });
  await until(() => published.some((e) => e.type === "turn-ended"));
  const types = published.map((e) => e.type);
  // conversation（system/init の id）は initialize の応答（ready）より先に来る
  assert.deepEqual(types.filter((t) => ["ready", "conversation", "turn-started", "turn-ended"].includes(t)), ["conversation", "ready", "turn-started", "turn-ended"]);
  assert.equal(activities.at(-1), "idle");
  assert.ok(activities.includes("working"), `activities: ${activities.join(",")}`);
  assert.ok(activities.indexOf("working") < activities.lastIndexOf("idle"));
  const ended = published.find((e) => e.type === "turn-ended") as Extract<AgentEvent, { type: "turn-ended" }>;
  assert.equal(ended.lastMessage, "reply");
  assert.equal(ended.outcome, "complete");
  assert.deepEqual(messages, ["reply"]);
});
