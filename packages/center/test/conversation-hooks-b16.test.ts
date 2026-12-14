/** B16: 会話の session で hooks・statusLine・transcript から AgentEvent・使用量を二重に流さない。許可待ちの知らせ。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { eventsFromHook } from "../src/agents/claude/hook-events.js";
import { projectDirName } from "../src/agents/claude/context-usage.js";
import type { AgentEvent } from "../src/agents/types.js";
import { createApprovalNotifier } from "../src/approval-notify.js";
import { createApprovals } from "../src/approvals.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { routeHookEvents } from "../src/conversation/hook-routing.js";
import type { SessionInfo } from "../src/sessions.js";
import { wireContextUsage } from "../src/usage-wiring.js";

const work = (): Promise<string> => mkdtemp(join(process.cwd(), ".tmp-b16-"));
const stop = (msg: string) => ({ hook_event_name: "Stop", last_assistant_message: msg });

function setup(conversation: boolean) {
  const hub = createAgentEventHub();
  const ended: AgentEvent[] = [];
  const memory: AgentEvent[] = [];
  const noted: AgentEvent[] = [];
  hub.subscribe((_n, evs) => { for (const e of evs) if (e.type === "turn-ended") ended.push(e); });
  const onHook = (payload: unknown) => routeHookEvents("s1", eventsFromHook(payload, Date.now), { conversation, publish: (n, e) => hub.publish(n, e), memory: (_n, e) => void memory.push(...e), note: (_n, e) => void noted.push(...e) });
  return { hub, ended, memory, noted, onHook };
}

test("B16: 会話の session は 1 turn に turn-ended（sessionMessage）が 1 回だけ。hooks の event は外部記憶へは渡る", () => {
  const { hub, ended, memory, noted, onHook } = setup(true);
  const bridge = createConversationAgentEvents({ publish: (evs) => hub.publish("s1", evs) });
  bridge.onEvent({ kind: "user_message", at: 1, text: "hi" } as never);
  bridge.onEvent({ kind: "assistant_block", at: 2, block: "text", text: "最後" } as never);
  bridge.onEvent({ kind: "turn_end", at: 3, result: "success" } as never);
  onHook(stop("最後"));
  assert.equal(ended.length, 1);
  assert.equal((ended[0] as { lastMessage: string | null }).lastMessage, "最後");
  assert.equal(memory.filter((e) => e.type === "turn-ended").length, 1, "外部記憶へは hooks の event が渡る");
  assert.equal(noted.length, 0);
});

test("B16: TUI の session は今のまま hooks から作業状態が動く", () => {
  const { ended, memory, noted, onHook } = setup(false);
  onHook(stop("x"));
  assert.equal(ended.length, 1);
  assert.equal(noted.length, 1);
  assert.equal(memory.length, 0, "外部記憶へは agentEvents の購読者が渡す（直接は渡さない）");
});

test("B16: 会話の session は statusLine・transcript の usage を contextUsage に入れない（TUI は入る）", async () => {
  const dir = await work();
  try {
    const cdir = join(dir, "claude-config");
    const startedAt = new Date().toISOString();
    const mk = (name: string): SessionInfo => ({ name, path: join(dir, name), source: "session", state: "connected", startedAt, agent: "claude" }) as unknown as SessionInfo;
    const list = [mk("conv"), mk("tui")];
    const { contextUsage, claudeUsage } = wireContextUsage({ agentEvents: createAgentEventHub(), list: () => list, publishContext: () => {}, configDir: cdir, bridged: (n) => n === "conv" });
    const asst = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: "claude-opus-5-5", usage: { input_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });
    for (const n of ["conv", "tui"]) {
      const pdir = join(cdir, "projects", projectDirName(join(dir, n)));
      await mkdir(pdir, { recursive: true });
      await writeFile(join(pdir, "a.jsonl"), asst + "\n");
    }
    await claudeUsage.poll();
    assert.equal(contextUsage.get("conv"), null, "transcript の usage が入らない");
    assert.ok(contextUsage.get("tui"), "TUI は transcript の usage が入る");
    const sl = { context_window: { used_percentage: 12, total_input_tokens: 24_000, context_window_size: 200_000 } };
    assert.equal(claudeUsage.applyStatusLine("conv", sl, startedAt), false);
    assert.equal(contextUsage.get("conv"), null, "statusLine の usage が入らない");
    claudeUsage.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B16: 会話の session の ask で許可待ちを知らせる（確定までは 1 回。TUI の session には出さない）", async () => {
  const dir = await work();
  try {
    const a = await createApprovals(join(dir, "approvals.jsonl"), () => {});
    const sent: { s: string; t: string }[] = [];
    const n = createApprovalNotifier({ approvals: a, notify: async (s, t) => (sent.push({ s, t }), { ok: true }), exists: () => true, core: { input: () => true }, conversation: (s) => s === "conv", log: () => {}, submitDelayMs: 1 });
    const hub = createAgentEventHub();
    hub.subscribe((name, evs) => n.onEvents(name, evs, false));
    const bridge = createConversationAgentEvents({ publish: (evs) => hub.publish("conv", evs) });
    bridge.onEvent({ kind: "ask", at: 1, askId: "a1", type: "permission" } as never);
    bridge.onEvent({ kind: "ask", at: 2, askId: "a2", type: "permission" } as never);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.s, "conv");
    assert.match(sent[0]!.t, /許可待ち/);
    bridge.onEvent({ kind: "ask_resolved", at: 3, askId: "a1" } as never);
    bridge.onEvent({ kind: "ask", at: 4, askId: "a3", type: "question" } as never);
    assert.equal(sent.length, 2, "確定の後の次の問いでまた知らせる");
    hub.publish("tui", [{ type: "awaiting-user", at: 5, kind: "permission" }]);
    assert.equal(sent.length, 2);
    n.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
