/**
 * B22: center が始めていない turn（他の session の messenger の知らせで claude が自分で始める turn）を会話と作業状態に出す。
 * normalize の見分け（peer の発言 / center の echo / command_lifecycle）と、偽の claude で supervisor の状態・B15 の橋を確かめる。
 * 本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNormalizer, isExternalUserLine, PEER_TEXT_MAX } from "../src/conversation/normalize.js";
import { classifyStreamLine } from "../src/conversation/types.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import type { AgentEvent } from "../src/agents/types.js";
import type { ConversationEvent } from "../src/conversation/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-peer-turn-"));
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

const PEER_LINE = {
  type: "user",
  session_id: "s1",
  isReplay: true,
  isSynthetic: true,
  origin: { kind: "peer", from: "unknown", verifiedPeerPid: 4242 },
  message: { role: "user", content: "Another Claude session sent a message:\n[agent-messenger] 未読 1 件" },
};

test("normalize: peer の user 行は user_message（from peer）、center の echo は出さない", () => {
  const n = createNormalizer({ now: () => 1 });
  const peer = n.push(classifyStreamLine(PEER_LINE));
  assert.equal(peer.length, 1);
  const ev = (peer[0] as { event: ConversationEvent }).event;
  assert.equal(ev.kind, "user_message");
  if (ev.kind !== "user_message") return;
  assert.deepEqual(ev.from, { kind: "peer", id: "4242" });
  assert.equal(ev.queued, false);
  assert.match(ev.text, /^Another Claude session/);
  // echo（origin 無し・isReplay だけ）と center の origin は出さない
  assert.deepEqual(n.push(classifyStreamLine({ type: "user", isReplay: true, message: { role: "user", content: "hello" } })), []);
  assert.deepEqual(n.push(classifyStreamLine({ type: "user", origin: { kind: "user" }, message: { role: "user", content: "hello" } })), []);
  // 長い本文は先頭だけ
  const long = n.push(classifyStreamLine({ ...PEER_LINE, message: { role: "user", content: [{ type: "text", text: "x".repeat(PEER_TEXT_MAX + 50) }] } }));
  assert.equal(((long[0] as { event: { text: string } }).event.text).length, PEER_TEXT_MAX);
});

test("normalize: 見分けは origin の形が変わっても落ちない", () => {
  assert.equal(isExternalUserLine({ origin: { kind: "peer" } }), true);
  assert.equal(isExternalUserLine({ origin: { kind: "channel", from: { name: "a" } } }), true);
  assert.equal(isExternalUserLine({ isSynthetic: true }), true);
  assert.equal(isExternalUserLine({ isSynthetic: true, origin: "peer" }), true);
  assert.equal(isExternalUserLine({}), false);
  assert.equal(isExternalUserLine({ origin: null }), false);
  assert.equal(isExternalUserLine({ origin: "peer" }), false);
  assert.equal(isExternalUserLine({ origin: { kind: 3 } }), false);
  assert.equal(isExternalUserLine({ origin: { kind: "center" } }), false);
  const n = createNormalizer();
  for (const origin of [null, 1, "x", [], { kind: "peer", from: 5, verifiedPeerPid: {} }]) {
    assert.doesNotThrow(() => n.push(classifyStreamLine({ ...PEER_LINE, origin })));
  }
  const [o] = n.push(classifyStreamLine({ ...PEER_LINE, origin: { kind: "peer", from: "alice@h", verifiedPeerPid: {} } }));
  assert.deepEqual((o as { event: { from: unknown } }).event.from, { kind: "peer", label: "alice@h" });
  // peer の印が付いていても tool_result だけの行は user_message にしない
  const tr = n.push(classifyStreamLine({ ...PEER_LINE, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "r" }] } }));
  assert.deepEqual(tr.map((x) => (x as { event: ConversationEvent }).event.kind), ["tool_result"]);
});

test("normalize: command_lifecycle は notice にしない", () => {
  const n = createNormalizer();
  assert.deepEqual(n.pushText(JSON.stringify({ type: "command_lifecycle", state: "started", command_id: "a" })), []);
  assert.deepEqual(n.pushText(JSON.stringify({ type: "command_lifecycle", state: "completed", command_id: "a" })), []);
});

function setup(env: Record<string, string>) {
  const name = `s-${Math.random().toString(36).slice(2, 8)}`;
  const startedAt = new Date().toISOString();
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  const tracker = createSessionActivityTracker();
  const activities: string[] = [];
  const published: AgentEvent[] = [];
  const states: SupervisorState[] = [];
  const events: ConversationEvent[] = [];
  const bridge = createConversationAgentEvents({
    publish: (evs) => {
      published.push(...evs);
      if (tracker.applyEvents(name, evs, startedAt)) activities.push(tracker.get(name, startedAt, true).activity);
    },
  });
  const unsub = hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => {
    if (item.kind === "partial") return;
    events.push(item);
    bridge.onEvent(item);
  });
  stops.push(unsub);
  const s = createClaudeTestConversation({
    session: name,
    guard,
    hub,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    onStateChange: (st, prev) => {
      states.push(st);
      bridge.onStateChange(st, prev);
    },
    onRestart: (info) => bridge.onRestart(info),
    onSessionId: (id, prev) => bridge.onSessionId(id, prev),
  });
  stops.push(() => s.stop());
  return { s, published, activities, states, events };
}

test("偽の claude: peer の turn で user_message（from peer）・busy → ready・turn-started → turn-ended、notice は出ない", async () => {
  const t = setup({ FAKE_PEER: "1" });
  assert.deepEqual(await t.s.start(), { ok: true });
  await until(() => t.published.some((e) => e.type === "turn-ended"));
  await until(() => t.s.state === "ready" && t.states.filter((x) => x === "ready").length >= 2);
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
  const um = t.events.filter((e) => e.kind === "user_message");
  assert.equal(um.length, 1);
  assert.equal(um[0]!.kind === "user_message" && um[0]!.from.kind, "peer");
  assert.equal(t.events.some((e) => e.kind === "notice" && e.code === "unknown_line"), false);
  const turn = t.published.filter((e) => e.type === "turn-started" || e.type === "turn-ended");
  assert.deepEqual(turn.map((e) => e.type), ["turn-started", "turn-ended"]);
  const ended = turn[1] as Extract<AgentEvent, { type: "turn-ended" }>;
  assert.equal(ended.lastMessage, "peer-reply");
  assert.equal(ended.outcome, "complete");
  assert.ok(t.activities.includes("working"), `activities: ${t.activities.join(",")}`);
  assert.equal(t.activities.at(-1), "idle");
});

test("偽の claude: center の発言の echo は二重にならず、command_lifecycle は notice にならない", async () => {
  const t = setup({ FAKE_ECHO: "1" });
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(await t.s.send("hello"), true);
  await until(() => t.published.some((e) => e.type === "turn-ended"));
  await new Promise((r) => setTimeout(r, 50));
  const um = t.events.filter((e) => e.kind === "user_message");
  assert.equal(um.length, 1);
  assert.equal(um[0]!.kind === "user_message" && um[0]!.from.kind, "center");
  assert.equal(t.events.some((e) => e.kind === "notice"), false);
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
  assert.deepEqual(t.published.filter((e) => e.type === "turn-started").length, 1);
  assert.equal(t.s.state, "ready");
});
