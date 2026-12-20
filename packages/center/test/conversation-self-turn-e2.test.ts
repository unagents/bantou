/**
 * E2-2: claude が自分で始めた turn（center の send も command_lifecycle も user 行も無い。assistant・tool の呼び出し・partial が来る）も作業中（busy）にする。
 * 偽の driver で行を直接流す。本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { classifyStreamLine } from "../src/conversation/types.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import type { ClaudeStreamDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-driver";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-self-turn-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
/** plugin の event は非同期の口を通って届く。流した行が管理に届き切るまで、macrotask を数回回す */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r)); };
const until = async (f: () => boolean) => {
  const end = Date.now() + 3000;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function setup() {
  const name = `s-${Math.random().toString(36).slice(2, 8)}`;
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  const states: SupervisorState[] = [];
  let feed: (v: unknown) => void = () => {};
  const startedAt = new Date().toISOString();
  const tracker = createSessionActivityTracker();
  const activities: string[] = [];
  const bridge = createConversationAgentEvents({
    publish: (evs) => {
      if (tracker.applyEvents(name, evs, startedAt)) activities.push(tracker.get(name, startedAt, true).activity);
    },
  });
  hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => {
    if (item.kind !== "partial") bridge.onEvent(item);
  });
  const s = createClaudeTestConversation({
    session: name, guard, hub, budget, claudePath: process.execPath, cwd: ROOT, env: {}, contextPoll: false,
    onStateChange: (st, prev, cause) => {
      states.push(st);
      bridge.onStateChange(st, prev, cause);
    },
    driverFactory: (o: ClaudeStreamDriverOptions) => {
      feed = (v) => o.onLine(classifyStreamLine(v));
      return {
        pid: process.pid,
        exited: null,
        send: (v: unknown) => {
          const r = v as { type?: string; request_id?: string };
          if (r.type === "control_request") setImmediate(() => feed({ type: "control_response", response: { subtype: "success", request_id: r.request_id, response: { capabilities: [], commands: [] } } }));
          return true;
        },
        stop: async () => ({ code: 0, signal: null }),
      };
    },
  });
  assert.deepEqual(await s.start(), { ok: true });
  return { s, states, activities, tracker, name, startedAt, feed: async (v: unknown) => { feed(v); await settle(); } };
}
const asst = (id: string, content: unknown[] = [{ type: "text", text: "hi" }], extra = {}) => ({ type: "assistant", session_id: "s1", message: { id, role: "assistant", content }, ...extra });
const result = { type: "result", subtype: "success", session_id: "s1", is_error: false, result: "x" };

test("ready で assistant の出力が来たら busy、result で ready", async () => {
  const t = await setup();
  assert.equal(t.s.state, "ready");
  await t.feed(asst("m1"));
  assert.equal(t.s.state, "busy");
  await t.feed(result);
  assert.equal(t.s.state, "ready");
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
});

test("tool の呼び出し・partial（message_start）でも busy", async () => {
  const a = await setup();
  await a.feed(asst("m1", [{ type: "tool_use", id: "tu", name: "Bash", input: {} }]));
  assert.equal(a.s.state, "busy");
  const b = await setup();
  await b.feed({ type: "stream_event", session_id: "s1", event: { type: "message_start", message: { id: "m9" } } });
  assert.equal(b.s.state, "busy");
  await b.feed(result);
  assert.equal(b.s.state, "ready");
});

test("result の後に遅れて来た同じ turn の断片・replay・system の行は busy にしない", async () => {
  const t = await setup();
  await t.feed(asst("m1"));
  await t.feed({ type: "stream_event", session_id: "s1", event: { type: "message_start", message: { id: "m1" } } });
  await t.feed(result);
  assert.equal(t.s.state, "ready");
  await t.feed(asst("m1"));
  await t.feed({ type: "stream_event", session_id: "s1", event: { type: "message_start", message: { id: "m1" } } });
  await t.feed({ type: "stream_event", session_id: "s1", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "a" } } });
  assert.equal(t.s.state, "ready");
  await t.feed(asst("old", [{ type: "text", text: "past" }], { isReplay: true }));
  // requesting だけ・init だけでは busy にしない（init の後の requesting は次の turn の始まり。conversation-real-stream の #7）
  await t.feed({ type: "system", subtype: "status", status: "requesting", session_id: "s1" });
  assert.equal(t.s.state, "ready");
  await t.feed({ type: "system", subtype: "init", session_id: "s1" });
  assert.equal(t.s.state, "ready");
  // 新しい message id なら次の turn
  await t.feed(asst("m2"));
  assert.equal(t.s.state, "busy");
});

test("center の send の turn は今まで通り（busy → ready）", async () => {
  const t = await setup();
  assert.equal(await t.s.send("hello"), true);
  await t.feed(asst("m1"));
  await t.feed(result);
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
});

test("自分で始めた turn は作業状態 working、result の後で idle", async () => {
  const t = await setup();
  await t.feed(asst("m1"));
  assert.equal(t.tracker.get(t.name, t.startedAt, true).activity, "working");
  await t.feed(result);
  await until(() => t.tracker.get(t.name, t.startedAt, true).activity === "idle");
  assert.deepEqual(t.activities.filter((a, i, arr) => a !== arr[i - 1]), ["idle", "working", "idle"]);
});
