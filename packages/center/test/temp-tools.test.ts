import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createSessionMcpServer } from "../src/server.js";
import { createApprovals } from "../src/approvals.js";
import { createSendToMain, type SendToMainAskEvent, type SendToMainResolvedEvent } from "../src/temp/send-to-main.js";
import { MAIN_CONVERSATION_ENTRY_CHARS, MAIN_CONVERSATION_TOTAL_CHARS, SUB_ALLOWED_TOOLS, type ConversationSource } from "../src/temp/temp-tools.js";
import { registerCoordinatorTools } from "../src/coordinator.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ConversationEvent, ConversationPage } from "../src/conversation/types.js";
import type { RemoteManager } from "../src/remotes.js";

const remotes = {
  list: (f: unknown) => [{ called: "list", f }],
  scopeOf: () => ({ servers: undefined, out_of_scope: 0 }),
  send: async () => ({}), stop: async () => ({}), reply: async () => ({}), wait: async () => ({}),
} as unknown as RemoteManager;

const text = (r: unknown): string => (r as { content: { text: string }[] }).content[0]!.text;
const head = (seq: number) => ({ seq, at: 1000 + seq, sessionId: "s" });

function source(events: ConversationEvent[], hasOlder = false): ConversationSource & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    page(session: string, cursor: unknown, limit: number): ConversationPage {
      calls.push({ session, cursor, limit });
      return { events, oldestSeq: events[0]?.seq ?? null, headSeq: events.at(-1)?.seq ?? 0, epoch: "e", hasOlder, truncatedBefore: false, partial: [] };
    },
  };
}
const user = (seq: number, t: string, kind = "user"): ConversationEvent => ({ ...head(seq), kind: "user_message", text: t, from: { kind }, queued: false });
const cap = (seq: number, t: string): ConversationEvent => ({ ...head(seq), kind: "assistant_block", messageId: "m", index: 0, block: "text", text: t });

async function connect(opts: { owner?: string; sub?: Parameters<typeof createSessionMcpServer>[0]["sub"]; approvals?: Awaited<ReturnType<typeof createApprovals>> } = {}) {
  const s = createSessionMcpServer({ remotes, owner: opts.owner ?? "pm1", ...(opts.sub ? { sub: opts.sub } : {}), ...(opts.approvals ? { approvals: opts.approvals } : {}), resession: { request: async () => ({}) } as never, messenger: { send: async () => {}, peers: async () => [] } });
  const [c2, s2] = InMemoryTransport.createLinkedPair();
  const cl = new Client({ name: "t", version: "0" });
  await Promise.all([s.connect(s2), cl.connect(c2)]);
  return cl;
}
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();

test("sub: tools/list は許可リストの道具だけ。main は今のまま（sub の道具が増えない）", async () => {
  const stm = createSendToMain({ deliver: async () => ({ ok: true, queued: false }), publish: () => {} });
  const main = await connect({ messenger: undefined } as never);
  const mainNames = await names(main);
  assert.ok(mainNames.includes("remote_send") && mainNames.includes("worker_reply") && mainNames.includes("session_resession"));
  assert.ok(!mainNames.includes("main_conversation") && !mainNames.includes("send_to_main"));
  const sub = await connect({ sub: { key: "pm1#temp", conversations: source([]), sendToMain: stm } });
  const subNames = await names(sub);
  assert.deepEqual(subNames, ["main_conversation", "remote_list", "send_to_main", "task_status"]);
  for (const n of subNames) assert.ok(SUB_ALLOWED_TOOLS.includes(n));
});

test("sub: 許可に無い道具は全部断る（日本語の理由）。approval の読む側は通る", async () => {
  const dir = mkdtempSync(join(process.cwd(), ".tmp-temp-tools-"));
  try {
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const sub = await connect({ approvals, sub: { key: "pm1#temp" } });
  assert.deepEqual(await names(sub), ["approval_check", "approval_get", "main_conversation", "remote_list", "send_to_main", "task_status"]);
  const denied = ["remote_send", "remote_create", "remote_stop", "remote_wait", "worker_reply", "session_resession", "approval_request", "approval_ack", "approval_withdraw", "message_send", "message_peers", "coordinator_session_create", "coordinator_session_sleep", "future_tool"];
  for (const n of denied) {
    const r = await sub.callTool({ name: n, arguments: {} });
    assert.equal(r.isError, true, n);
    assert.match(text(r), /一時チャットでは/, n);
  }
  const ok = await sub.callTool({ name: "approval_check", arguments: { operation: "x", option: "y" } });
  assert.notEqual(ok.isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sub: remote_list・task_status は main の名前で引く", async () => {
  const seen: unknown[] = [];
  const spy = { ...remotes, list: (f: unknown) => (seen.push(f), []) } as unknown as RemoteManager;
  const s = createSessionMcpServer({ remotes: spy, owner: "pm1", sub: { key: "pm1#temp" } });
  const [c2, s2] = InMemoryTransport.createLinkedPair();
  const cl = new Client({ name: "t", version: "0" });
  await Promise.all([s.connect(s2), cl.connect(c2)]);
  await cl.callTool({ name: "remote_list", arguments: {} });
  await cl.callTool({ name: "task_status", arguments: {} });
  assert.ok(seen.length >= 2);
  for (const f of seen) assert.equal((f as { owner: string }).owner, "pm1");
});

test("token: sub は別の表。取り消し後は使えない。他の session の sub・main の token では通らない", () => {
  const t = createSessionTokens();
  const mainTok = t.issue("pm1");
  const subTok = t.issueSub("pm1#temp");
  assert.deepEqual(t.authenticate("pm1", mainTok), { role: "main", main: "pm1" });
  assert.deepEqual(t.authenticate("pm1#temp", subTok), { role: "sub", main: "pm1" });
  assert.equal(t.authenticate("pm1#temp", mainTok), undefined);
  assert.equal(t.authenticate("pm1", subTok), undefined);
  assert.equal(t.authenticate("pm2#temp", subTok), undefined);
  const other = t.issueSub("pm2#temp");
  assert.equal(t.authenticate("pm1#temp", other), undefined);
  t.revoke("pm1");
  assert.equal(t.authenticate("pm1#temp", subTok)?.role, "sub", "main の取り消しは sub に影響しない");
  t.revokeSub("pm1#temp");
  assert.equal(t.authenticate("pm1#temp", subTok), undefined);
  assert.equal(t.hasSub("pm1#temp"), false);
  assert.throws(() => t.issueSub("pm1"));
});

test("main_conversation: 件数・文字数・伏せ字・空・続き", async () => {
  const evs: ConversationEvent[] = [];
  for (let i = 1; i <= 30; i++) evs.push(i % 2 ? user(i, `u${i}`) : cap(i, `c${i}`));
  const src = source(evs, true);
  const sub = await connect({ sub: { key: "pm1#temp", conversations: src } });
  const r = JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: {} })));
  assert.equal(r.entries.length, 20);
  assert.equal(r.entries.at(-1).text, "c30");
  assert.equal(r.truncated, true);
  assert.equal(typeof r.nextBefore, "number");
  assert.equal((src.calls[0] as { session: string }).session, "pm1");
  const r2 = JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: { limit: 100 } })));
  assert.equal(r2.entries.length, 30);
  const over = await sub.callTool({ name: "main_conversation", arguments: { limit: 101 } });
  assert.equal(over.isError, true);
  await sub.callTool({ name: "main_conversation", arguments: { before: 5 } });
  assert.deepEqual((src.calls.at(-1) as { cursor: unknown }).cursor, { before: 5 });
});

test("main_conversation: 1 件 2000 文字・全体 30000 文字・伏せ字・画像・状態・ctx・kind", async () => {
  const big = "あ".repeat(5000);
  const evs: ConversationEvent[] = [
    user(1, ""),
    user(2, "token: abcd1234secretvalue と Authorization: Bearer abc.def.ghi"),
    { ...head(3), kind: "tool_call", toolUseId: "t", name: "Bash", input: { command: "curl -H 'Bearer zzz999' x" } },
    { ...head(4), kind: "status", state: "running" },
    { ...head(5), kind: "context", totalTokens: 1, percentage: 41.6 },
    cap(6, big),
  ];
  const sub = await connect({ sub: { key: "pm1#temp", conversations: source(evs) } });
  const r = JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: {} })));
  assert.equal(r.state, "作業中");
  assert.equal(r.ctxPercent, 42);
  assert.equal(r.entries.length, 3);
  assert.equal(r.entries[0].text, "（画像）");
  assert.ok(!r.entries[1].text.includes("abcd1234secretvalue") && !r.entries[1].text.includes("abc.def.ghi"));
  assert.equal(r.entries[2].truncated, true);
  assert.ok(r.entries[2].text.length <= MAIN_CONVERSATION_ENTRY_CHARS + 10);
  const all = JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: { kind: "all" } })));
  const tool = all.entries.find((e: { role: string }) => e.role === "tool");
  assert.match(tool.text, /^Bash: curl/);
  assert.ok(!tool.text.includes("zzz999"));
  // 全体の上限
  const many: ConversationEvent[] = Array.from({ length: 40 }, (_, i) => cap(i + 1, "x".repeat(1900)));
  const sub2 = await connect({ sub: { key: "pm1#temp", conversations: source(many) } });
  const r3 = JSON.parse(text(await sub2.callTool({ name: "main_conversation", arguments: { limit: 100 } })));
  assert.equal(r3.truncated, true);
  assert.ok(r3.entries.reduce((n: number, e: { text: string }) => n + e.text.length, 0) <= MAIN_CONVERSATION_TOTAL_CHARS);
});

test("main_conversation: 空の会話", async () => {
  const sub = await connect({ sub: { key: "pm1#temp", conversations: source([]) } });
  const r = JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: {} })));
  assert.deepEqual(r.entries, []);
  assert.equal(r.state, "不明");
  assert.equal(r.ctxPercent, null);
});

function stmFixture(over: { deliver?: (s: string, t: string, f: unknown) => Promise<never> | unknown; timeoutMs?: number } = {}) {
  const delivered: { session: string; text: string; from: unknown }[] = [];
  const events: (SendToMainAskEvent | SendToMainResolvedEvent)[] = [];
  const stm = createSendToMain({
    deliver: (async (session: string, t: string, from: unknown) => {
      delivered.push({ session, text: t, from });
      return over.deliver ? over.deliver(session, t, from) : { ok: true, queued: false };
    }) as never,
    publish: (_k, ev) => events.push(ev),
    ...(over.timeoutMs ? { timeoutMs: over.timeoutMs } : {}),
  });
  return { stm, delivered, events };
}
const ask = (events: unknown[]) => events[0] as SendToMainAskEvent;

test("send_to_main: 確認を出し、送るで main へ（印・先頭の文）。まだ送らない", async () => {
  const { stm, delivered, events } = stmFixture();
  const sub = await connect({ sub: { key: "pm1#temp", sendToMain: stm } });
  const p = sub.callTool({ name: "send_to_main", arguments: { text: "結果です" } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(delivered.length, 0);
  assert.equal(ask(events).type, "send_to_main");
  assert.equal(ask(events).input.text, "結果です");
  assert.equal(ask(events).session, "pm1");
  const a = await stm.answer(ask(events).askId, "send", { kind: "web" });
  assert.deepEqual(a.ok && a.resolution, "sent");
  const r = JSON.parse(text(await p));
  assert.equal(r.status, "sent");
  assert.deepEqual(delivered, [{ session: "pm1", text: "[一時チャットより]\n結果です", from: { kind: "temp-chat", label: "一時チャット" } }]);
  assert.equal((events[1] as SendToMainResolvedEvent).resolution, "sent");
});

test("send_to_main: 2 回押しても 1 回だけ。取りやめは送らない", async () => {
  const f = stmFixture();
  const p = f.stm.request({ session: "pm1", key: "pm1#temp", text: "a" });
  const id = ask(f.events).askId;
  const [x, y] = await Promise.all([f.stm.answer(id, "send", { kind: "web" }), f.stm.answer(id, "send", { kind: "web" })]);
  assert.equal(f.delivered.length, 1);
  assert.equal([x, y].filter((r) => r.ok).length, 1);
  assert.equal((await p).status, "sent");
  const g = stmFixture();
  const p2 = g.stm.request({ session: "pm1", key: "pm1#temp", text: "b" });
  await g.stm.answer(ask(g.events).askId, "cancel", { kind: "web" });
  assert.equal((await p2).status, "declined");
  assert.equal(g.delivered.length, 0);
  assert.deepEqual(await g.stm.answer(ask(g.events).askId, "send", { kind: "web" }), { ok: false, reason: "already_resolved", resolution: "cancelled" });
  assert.equal(g.delivered.length, 0);
});

test("send_to_main: 期限切れ・sub が閉じた時は送らない", async () => {
  const f = stmFixture({ timeoutMs: 30 });
  const r = await f.stm.request({ session: "pm1", key: "pm1#temp", text: "a" });
  assert.equal(r.status, "expired");
  assert.deepEqual(await f.stm.answer(ask(f.events).askId, "send", { kind: "web" }), { ok: false, reason: "already_resolved", resolution: "expired" });
  assert.equal(f.delivered.length, 0);
  const g = stmFixture();
  const p = g.stm.request({ session: "pm1", key: "pm1#temp", text: "a" });
  g.stm.closeKey("pm1#temp");
  assert.equal((await p).status, "closed");
  assert.equal(g.delivered.length, 0);
});

test("send_to_main: main が居ない・動作中（queued）・本文の検査・重ね掛け", async () => {
  const f = stmFixture({ deliver: async () => ({ ok: false, reason: "main は停止中" }) });
  const p = f.stm.request({ session: "pm1", key: "pm1#temp", text: "a" });
  const a = await f.stm.answer(ask(f.events).askId, "send", { kind: "web" });
  assert.equal(a.ok && a.resolution, "failed");
  const r = await p;
  assert.equal(r.status, "no_main");
  assert.match(r.message, /main が居ない（main は停止中）/);
  const q = stmFixture({ deliver: async () => ({ ok: true, queued: true }) });
  const p2 = q.stm.request({ session: "pm1", key: "pm1#temp", text: "a" });
  await q.stm.answer(ask(q.events).askId, "send", { kind: "web" });
  const r2 = await p2;
  assert.equal(r2.status === "sent" && r2.queued, true);
  const v = stmFixture();
  assert.equal((await v.stm.request({ session: "pm1", key: "k#temp", text: "x".repeat(8001) })).status, "rejected");
  assert.equal((await v.stm.request({ session: "pm1", key: "k#temp", text: "  " })).status, "rejected");
  void v.stm.request({ session: "pm1", key: "k#temp", text: "1" });
  assert.equal((await v.stm.request({ session: "pm1", key: "k#temp", text: "2" })).status, "rejected");
  assert.equal(v.stm.pending("k#temp").length, 1);
  v.stm.closeKey("k#temp");
});

test("coordinator: 役割 sub は session_brief だけ", async () => {
  const mk = async (role?: "sub") => {
    const s = new McpServer({ name: "c", version: "0" });
    registerCoordinatorTools(s, { sessions: async () => [], createSession: async () => ({ name: "", state: "" }), sleepSession: async () => ({}) as never }, role ? { role } : {});
    const [c2, s2] = InMemoryTransport.createLinkedPair();
    const cl = new Client({ name: "t", version: "0" });
    await Promise.all([s.connect(s2), cl.connect(c2)]);
    return names(cl);
  };
  assert.deepEqual(await mk("sub"), ["session_brief"]);
  assert.deepEqual(await mk(), ["coordinator_session_create", "coordinator_session_sleep", "session_brief"]);
});

test("main_conversation: 状態は turn_end を見る（待機・返事待ち・裏の作業）", async () => {
  const run = async (evs: ConversationEvent[]) => {
    const sub = await connect({ sub: { key: "pm1#temp", conversations: source(evs) } });
    return JSON.parse(text(await sub.callTool({ name: "main_conversation", arguments: {} })));
  };
  const ask = (n: number) => ({ ...head(n), kind: "ask", askId: "a1", type: "permission", toolName: "Bash", input: {} }) as ConversationEvent;
  const idle = await run([user(1, "x"), { ...head(2), kind: "status", state: "running" }, cap(3, "y"), { ...head(4), kind: "turn_end", result: "success" }]);
  assert.equal(idle.state, "待機");
  assert.equal(idle.background, 0);
  const running = await run([{ ...head(1), kind: "turn_end", result: "success" }, { ...head(2), kind: "status", state: "running" }]);
  assert.equal(running.state, "作業中");
  const asking = await run([{ ...head(1), kind: "status", state: "running" }, ask(2)]);
  assert.equal(asking.state, "返事待ち");
  const answered = await run([{ ...head(1), kind: "status", state: "running" }, ask(2), { ...head(3), kind: "ask_resolved", askId: "a1", decision: "allow", by: { kind: "user" } } as unknown as ConversationEvent]);
  assert.equal(answered.state, "作業中");
  const bg = await run([
    { ...head(1), kind: "task", taskId: "t1", phase: "started" } as ConversationEvent,
    { ...head(2), kind: "task", taskId: "t2", phase: "started" } as ConversationEvent,
    { ...head(3), kind: "task", taskId: "t1", phase: "notification" } as ConversationEvent,
    { ...head(4), kind: "turn_end", result: "success" },
  ]);
  assert.equal(bg.state, "待機");
  assert.equal(bg.background, 1);
});
