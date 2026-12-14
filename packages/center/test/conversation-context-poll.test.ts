/**
 * B10: get_context_usage を result の後に呼び、context の event → 橋の usage の AgentEvent → Session の contextUsage まで。
 * 偽の claude（fixtures/fake-claude-supervisor.mjs の FAKE_CTX・FAKE_CTX_DELAY_MS）。本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createContextPoll, parseContextUsage } from "../src/conversation/context-poll.js";
import { createCodexNormalizer } from "../src/conversation/codex-normalize.js";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { createContextUsageTracker } from "../src/context-usage.js";
import type { AgentEvent } from "../src/agents/types.js";
import type { ControlResult } from "../src/conversation/control-channel.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-context-poll-"));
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

const setup = (name: string, env: Record<string, string>) => {
  const startedAt = new Date().toISOString();
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  // usage-wiring と同じ受け口: agentEvents → contextUsage
  const agentEvents = createAgentEventHub();
  const changed: string[] = [];
  const contextUsage = createContextUsageTracker({ targets: () => [{ name, path: ROOT, startedAt, running: true, freshStart: false }], onChange: (n) => changed.push(n) });
  contextUsage.attach(agentEvents);
  const published: AgentEvent[] = [];
  const bridge = createConversationAgentEvents({
    publish: (evs) => {
      published.push(...evs);
      agentEvents.publish(name, evs);
    },
  });
  stops.push(hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => {
    if (item.kind !== "partial") bridge.onEvent(item);
  }));
  const ctrlOut = join(ROOT, `${name}.control`);
  const s = createConversationSupervisor({
    session: name,
    guard,
    hub,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_CONTROL_OUT: ctrlOut, ...env },
    onStateChange: (st, prev) => bridge.onStateChange(st, prev),
  });
  stops.push(() => s.stop());
  const ctxCalls = () => (existsSync(ctrlOut) ? readFileSync(ctrlOut, "utf8").split("\n").filter((l) => l.includes("get_context_usage")).length : 0);
  return { s, hub, published, contextUsage, changed, ctxCalls, startedAt };
};

test("result の後に get_context_usage を呼び、usage の AgentEvent で Session の contextUsage が替わる", async () => {
  const t = setup("ctx-a", {});
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(t.ctxCalls(), 0, "turn の前には呼ばない");
  t.s.send("hello");
  await until(() => t.contextUsage.get("ctx-a") !== null);
  const u = t.contextUsage.get("ctx-a")!;
  assert.equal(u.usedTokens, 1000);
  assert.equal(u.windowTokens, 200000);
  assert.equal(u.percent, 0.5);
  assert.equal(u.model, "claude-x");
  assert.ok(t.changed.includes("ctx-a"));
  const ev = t.published.find((e) => e.type === "usage") as Extract<AgentEvent, { type: "usage" }>;
  assert.deepEqual({ ...ev, at: 0 }, { type: "usage", at: 0, usedTokens: 1000, windowTokens: 200000, percent: 0.5, model: "claude-x" });
  assert.ok(t.hub.page("ctx-a", { latest: true }, 50).events.some((i) => i.kind === "context"), "hub に context の event");
  // 次の turn の後に値が替わる
  t.s.send("again");
  await until(() => t.contextUsage.get("ctx-a")?.usedTokens === 2000);
  assert.equal(t.ctxCalls(), 2);
});

test("unsupported なら以後呼ばず、turn は普通に回る", async () => {
  const t = setup("ctx-b", { FAKE_CTX: "unsupported" });
  assert.deepEqual(await t.s.start(), { ok: true });
  t.s.send("one");
  await until(() => t.ctxCalls() === 1 && t.s.state === "ready");
  await new Promise((r) => setTimeout(r, 50));
  t.s.send("two");
  await until(() => t.published.filter((e) => e.type === "turn-ended").length === 2);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.ctxCalls(), 1, "unsupported の後は呼ばない");
  assert.equal(t.contextUsage.get("ctx-b"), null);
  assert.equal(t.s.state, "ready");
});

test("答えが遅れて次の turn が始まっても壊れない（前の turn の終わりの値として採る）", async () => {
  const t = setup("ctx-c", { FAKE_CTX_DELAY_MS: "200" });
  assert.deepEqual(await t.s.start(), { ok: true });
  t.s.send("one");
  await until(() => t.ctxCalls() === 1);
  t.s.send("two"); // 答えを待つ間に次の turn
  await until(() => t.published.filter((e) => e.type === "turn-ended").length === 2);
  await until(() => t.contextUsage.get("ctx-c")?.usedTokens === 2000);
  assert.equal(t.s.state, "ready");
  const used = t.published.filter((e) => e.type === "usage").map((e) => (e as Extract<AgentEvent, { type: "usage" }>).usedTokens);
  assert.equal(used.at(-1), 2000, "最後は最新の答え");
});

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

test("codex の thread/tokenUsage/updated の context の event でも同じ usage の AgentEvent が出る", () => {
  const norm = createCodexNormalizer({ now: () => 5, sessionId: "th1" } as never);
  const out = (norm as unknown as { push(m: unknown): { type: string; event?: unknown }[] }).push({ method: "thread/tokenUsage/updated", params: { threadId: "th1", turnId: "t1", tokenUsage: { total: { totalTokens: 5000 }, last: { totalTokens: 10 }, modelContextWindow: 100000 } } });
  const ev = out.find((x) => x.type === "event")!.event as never;
  const published: AgentEvent[] = [];
  createConversationAgentEvents({ publish: (e) => published.push(...e) }).onEvent(ev);
  assert.deepEqual(published, [{ type: "usage", at: 5, usedTokens: 5000, windowTokens: 100000, percent: 5 }]);
});
