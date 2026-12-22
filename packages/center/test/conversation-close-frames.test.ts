/**
 * 会話が止まる・落ちる・起き直す時に、動いていた道具と subagent の枠が閉じる事（#8 S3h）。
 * 場面 × agent（Claude・Codex・一時チャット）ごとに、利用者の見る hub の event で確かめる:
 *   開いたままの枠が無い・状態が「作業中」で残らない・中断の印（turn_end interrupted）が 1 回・同じ枠を二重に閉じない。
 * 偽の driver（process は起こさない）だけを使う。閉じる契約は docs/design/agent-plugins.md「閉じる時」。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/claude/interactive";
import { createCodexConversation } from "../src/agents/codex/conversation.js";
import type { ConversationCreateInput } from "../src/agents/descriptor.js";
import type { AgentEvent } from "../src/agents/types.js";
import { parseConfig } from "../src/config.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub, type ConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { classifyStreamLine, type ConversationEvent } from "../src/conversation/types.js";
import { createCore } from "../src/core.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createTempChats } from "../src/temp/temp-chats.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-close-frames-"));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (f: () => boolean, what = "until", ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(5);
  }
};

// ---- 見る物 ----

type Frames = { openTools: string[]; openTasks: string[]; interrupted: (string | undefined)[]; doubled: string[] };
function framesOf(events: ConversationEvent[]): Frames {
  const tools = new Map<string, number>();
  const tasks = new Map<string, number>();
  for (const e of events) {
    if (e.kind === "tool_call") tools.set(e.toolUseId, 0);
    else if (e.kind === "tool_result") tools.set(e.toolUseId, (tools.get(e.toolUseId) ?? 0) + 1);
    else if (e.kind === "task" && e.phase === "started") tasks.set(e.taskId, 0);
    else if (e.kind === "task" && e.phase === "notification") tasks.set(e.taskId, (tasks.get(e.taskId) ?? 0) + 1);
  }
  const pick = (m: Map<string, number>, f: (n: number) => boolean) => [...m].filter(([, n]) => f(n)).map(([id]) => id);
  return {
    openTools: pick(tools, (n) => n === 0),
    openTasks: pick(tasks, (n) => n === 0),
    doubled: [...pick(tools, (n) => n > 1), ...pick(tasks, (n) => n > 1)],
    interrupted: events.flatMap((e) => (e.kind === "turn_end" && e.result === "interrupted" ? [e.reason] : [])),
  };
}
const CLOSED = { openTools: [], openTasks: [], doubled: [] };
const restOf = ({ interrupted: _i, ...f }: Frames) => f;

// ---- 偽の claude（driver の差し替え） ----

type Feed = (v: Record<string, unknown>) => void;
/** 発言 "work" = 本体の Bash が動いている最中に、subagent とその子の道具も動く。"bg" = subagent を裏で起こして turn は終わる。 */
function fakeClaude(o: { stop?: "exit" | "hang" | "late" } = {}) {
  const procs: { feed: Feed; crash: () => void; stopped: boolean }[] = [];
  let pid = 900_000;
  const factory: NonNullable<InteractiveDeps["driverFactory"]> = (d) => {
    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    const feed: Feed = (v) => { if (!exited) d.onLine(classifyStreamLine(v)); };
    const exit = (code: number) => { if (exited) return; exited = { code, signal: null }; d.onExit?.(exited); };
    const proc = { feed, crash: () => exit(1), stopped: false };
    procs.push(proc);
    const assistant = (id: string, content: unknown[], parent: string | null = null) => feed({ type: "assistant", session_id: "sess-1", parent_tool_use_id: parent, message: { id, role: "assistant", content } });
    const result = () => feed({ type: "result", subtype: "success", session_id: "sess-1", is_error: false, terminal_reason: "completed", result: "ok" });
    const n = procs.length;
    const subagent = (bg: boolean) => {
      assistant(`m-a${n}`, [{ type: "tool_use", id: `agent${n}`, name: "Agent", input: {} }]);
      feed({ type: "system", subtype: "task_started", session_id: "sess-1", task_id: `task${n}`, tool_use_id: `agent${n}`, task_type: "local_agent", is_backgrounded: bg });
      if (bg) feed({ type: "user", session_id: "sess-1", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `agent${n}`, content: "launched" }] }, tool_use_result: { isAsync: true, status: "async_launched", agentId: `task${n}` } });
      assistant(`m-c${n}`, [{ type: "tool_use", id: `child${n}`, name: "Bash", input: {} }], `agent${n}`);
    };
    return {
      pid: ++pid,
      get exited() { return exited; },
      send: (v: unknown) => {
        const r = v as Record<string, any>;
        if (exited) return false;
        if (r.type === "control_request") setImmediate(() => feed({ type: "control_response", response: { subtype: "success", request_id: r.request_id, response: {} } }));
        if (r.type === "user") setImmediate(() => {
          const text = typeof r.message.content === "string" ? r.message.content : JSON.stringify(r.message.content);
          feed({ type: "system", subtype: "init", session_id: "sess-1", model: "claude-test", permissionMode: "default" });
          if (text.includes("work")) { assistant(`m-b${n}`, [{ type: "tool_use", id: `main${n}`, name: "Bash", input: {} }]); subagent(false); return; }
          if (text.includes("bg")) subagent(true);
          assistant(`m-t${n}`, [{ type: "text", text: "ok" }]);
          result();
        });
        return true;
      },
      stop: async () => {
        proc.stopped = true;
        if (o.stop === "hang") return new Promise<never>(() => undefined);
        if (o.stop === "late") await sleep(40); // process の終わりには時間が掛かる
        exit(0);
        return exited!;
      },
    };
  };
  return { factory, procs };
}

// ---- 偽の codex（app-server の driver の差し替え） ----

function fakeCodex(o: { stop?: "exit" | "hang" | "late" } = {}) {
  const procs: { crash: () => void; notify: (method: string, params: unknown) => void; ask: () => void }[] = [];
  let pid = 910_000;
  type Factory = NonNullable<NonNullable<ConversationCreateInput["overrides"]>["codexDriverFactory"]>;
  const factory: Factory = (d) => {
    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    const notify = (method: string, params: unknown) => { if (!exited) d.onNotification?.({ method, params } as never); };
    const waiting: Array<(r: never) => void> = [];
    const exit = (code: number) => { if (exited) return; exited = { code, signal: null }; for (const w of waiting.splice(0)) w({ ok: false, kind: "exited", method: "x" } as never); d.onExit?.(exited); };
    const ask = () => void d.onServerRequest?.({ id: "a1", method: "item/commandExecution/requestApproval", params: { threadId: "th-1", itemId: "i1", command: "ls", cwd: "/tmp" }, signal: new AbortController().signal } as never);
    procs.push({ crash: () => exit(1), notify, ask });
    const n = procs.length;
    const ok = (result: unknown) => Promise.resolve({ ok: true, result } as never);
    return {
      pid: ++pid, get exited() { return exited; }, pendingCount: 0, incomingCount: 0,
      request: () => ok({}), notify: () => true, initialize: () => ok({}),
      threadStart: () => ok({ thread: { id: "th-1" } }), threadResume: () => ok({ thread: { id: "th-1", turns: [] } }),
      turnStart: (p: { input: { text?: string }[] }) => {
        if (p.input[0]?.text === "noreply") return new Promise<never>((r) => waiting.push(r));
        setImmediate(() => {
          notify("turn/started", { threadId: "th-1", turn: { id: `tu-${n}` } });
          notify("item/started", { threadId: "th-1", turnId: `tu-${n}`, item: { type: "commandExecution", id: `main${n}`, command: "ls", cwd: "/tmp", status: "inProgress" } });
        });
        return ok({ turn: { id: `tu-${n}` } });
      },
      turnSteer: () => ok({}), turnInterrupt: () => ok({}),
      stop: async () => {
        if (o.stop === "hang") return new Promise<never>(() => undefined);
        if (o.stop === "late") await sleep(40);
        exit(0);
        return exited!;
      },
    } as never;
  };
  return { factory, procs };
}

// ---- 会話 1 つ（Claude・Codex で同じ見方） ----

let seq = 0;
type Conv = Awaited<ReturnType<typeof conversation>>;
async function conversation(agent: "claude" | "codex", o: { stop?: "exit" | "hang" | "late"; maxRestarts?: number } = {}) {
  const name = `s${++seq}`;
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  const askBroker = createAskBroker({ session: name, hub });
  const tracker = createSessionActivityTracker();
  const startedAt = new Date().toISOString();
  const published: AgentEvent[] = [];
  const bridge = createConversationAgentEvents({ publish: (evs) => { published.push(...evs); tracker.applyEvents(name, evs, startedAt); } });
  const events: ConversationEvent[] = [];
  hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => { if (item.kind !== "partial") { events.push(item); bridge.onEvent(item); } });
  const states: string[] = [];
  const common = {
    session: name, guard, hub, budget, askBroker, cwd: ROOT, env: {}, log: () => {},
    onStateChange: (st: never, prev: never, cause?: "output") => { states.push(st); bridge.onStateChange(st, prev, cause); },
    onRestart: (i: { attempt: number; sessionId: string | null }) => bridge.onRestart(i),
    onSessionId: (id: string, prev: string | null) => bridge.onSessionId(id, prev),
  };
  const claude = fakeClaude(o);
  const codex = fakeCodex(o);
  const sup = agent === "claude"
    ? createClaudeTestConversation({ ...common, claudePath: process.execPath, contextPoll: false, driverFactory: claude.factory, ...(o.maxRestarts !== undefined ? { maxRestarts: o.maxRestarts } : {}) })
    : createCodexConversation({ ...common, permissionMode: "default", addDirs: () => [], overrides: { codexPath: process.execPath, codexDriverFactory: codex.factory } } as unknown as ConversationCreateInput);
  cleanups.push(() => sup.stop());
  assert.deepEqual(await sup.start(), { ok: true });
  const view = () => { const v = tracker.get(name, startedAt, true); return { activity: v.activity, ...v.background }; };
  const work = async () => {
    assert.equal(await sup.send("work"), true);
    await until(() => framesOf(events).openTools.length === (agent === "claude" ? 3 : 1), "道具が動いている");
    assert.equal(sup.state, "busy");
    assert.equal(view().activity, "working");
  };
  return { name, sup, hub, events, states, published, view, work, procs: agent === "claude" ? claude.procs : codex.procs, askBroker, guard, codexNotify: codex.procs[0]?.notify, codexAsk: codex.procs[0]?.ask };
}

for (const agent of ["claude", "codex"] as const) {
  for (const stop of ["exit", "late"] as const) {
    test(`${agent} 停止（process が${stop === "exit" ? "すぐ" : "遅れて"}終わる）: 動いていた枠が閉じ、中断の印が 1 回、作業中で残らない`, async () => {
      const t = await conversation(agent, { stop });
      await t.work();
      await t.sup.stop();
      const at = t.events.length;
      assert.equal(t.sup.state, "stopped");
      assert.deepEqual(framesOf(t.events), { ...CLOSED, interrupted: [undefined] }); // reason 無し = 画面は「中断した」
      assert.equal(t.events.filter((e) => e.kind === "tool_call" || e.kind === "tool_result" || e.kind === "turn_end").at(-1)?.kind, "turn_end");
      assert.deepEqual(t.view(), { activity: "idle", subagents: 0, tasks: 0 });
      assert.equal(t.states.at(-1), "stopped");
      assert.equal(t.guard.isRunning(t.name), false);
      await sleep(60);
      assert.equal(t.events.length, at, "止まった後に event を足さない");
      assert.equal(t.events.some((e) => e.kind === "notice"), false, "止めただけなので、失敗の知らせは出さない");
    });
  }

  test(`${agent} 途中で落ちて起こし直す: 枠が閉じ、中断の印は divider の前に 1 回、ready に戻る`, async () => {
    const t = await conversation(agent);
    await t.work();
    t.procs[0]!.crash();
    await until(() => t.sup.state === "ready", "起こし直し");
    const f = framesOf(t.events);
    assert.deepEqual(restOf(f), CLOSED);
    assert.equal(f.interrupted.length, 1);
    const kinds = t.events.map((e) => e.kind);
    assert.ok(kinds.lastIndexOf("turn_end") < kinds.indexOf("divider"));
    assert.deepEqual(t.view(), { activity: "idle", subagents: 0, tasks: 0 });
    // 起き直した後に止めても、印を足さない
    await t.sup.stop();
    assert.equal(framesOf(t.events).interrupted.length, 1);
  });

  test(`${agent} 起こし直した後にも落ちる: failed になり、枠が閉じ、中断の印は turn ごとに 1 回`, async () => {
    const t = await conversation(agent);
    await t.work();
    t.procs[0]!.crash();
    await until(() => t.sup.state === "ready", "起こし直し");
    await t.sup.send("work");
    await until(() => framesOf(t.events).openTools.length > 0, "2 つ目の turn");
    t.procs[1]!.crash();
    await until(() => t.sup.state === "failed", "failed");
    const f = framesOf(t.events);
    assert.deepEqual(restOf(f), CLOSED);
    assert.equal(f.interrupted.length, 2);
    assert.deepEqual(t.view(), { activity: "idle", subagents: 0, tasks: 0 });
    assert.ok(t.events.some((e) => e.kind === "notice" && e.code === "process_exited" || e.kind === "notice" && e.code === "crashed"));
  });
}

test("process が止まらない（Claude・Codex を並べて見る）: 会話の上限（9 秒）で必ず返り、枠は閉じ、後から来た event は足さない", { timeout: 25_000 }, async () => {
  await Promise.all((["claude", "codex"] as const).map(async (agent) => {
    const t = await conversation(agent, { stop: "hang" });
    await t.work();
    const t0 = Date.now();
    await t.sup.stop();
    const ms = Date.now() - t0;
    assert.ok(ms >= 8_500 && ms < 12_000, `${agent}: ${ms}ms`);
    assert.equal(t.sup.state, "stopped");
    assert.deepEqual(framesOf(t.events), { ...CLOSED, interrupted: [undefined] });
    assert.equal(t.guard.isRunning(t.name), false);
    const at = t.events.length;
    t.procs[0]!.crash();
    await sleep(30);
    assert.equal(t.events.length, at);
  }));
});

test("claude 待機中に裏の subagent だけが動いている時の停止: 枠は閉じるが、本体の turn を中断にしない", async () => {
  const t = await conversation("claude", { stop: "late" });
  await t.sup.send("bg");
  await until(() => t.sup.state === "ready" && t.view().subagents === 1, "裏の subagent");
  await t.sup.stop();
  assert.deepEqual(framesOf(t.events), { ...CLOSED, interrupted: [] });
  assert.deepEqual(t.view(), { activity: "idle", subagents: 0, tasks: 0 });
});

test("codex 発言の答えを待つ間の停止: 失敗の知らせ（turn_start_failed）を出さない", async () => {
  const t = await conversation("codex", { stop: "late" });
  await t.sup.send("noreply");
  await t.sup.stop();
  assert.deepEqual(t.events.filter((e) => e.kind === "notice"), []);
  assert.equal(t.sup.state, "stopped");
});

test("許可の問いを待つ間の停止: 問いは process の終わりを待たず、すぐ取り消しになる。答え（deny）は claude に書かない", async () => {
  const t = await conversation("claude", { stop: "late" });
  await t.work();
  (t.procs[0] as { feed: Feed }).feed({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  await until(() => t.askBroker.pending().length === 1, "問い");
  const stopped = t.sup.stop();
  assert.equal(t.askBroker.pending().length, 0);
  assert.equal(t.events.filter((e) => e.kind === "ask_resolved").length, 1);
  assert.equal(t.sup.state, "busy"); // 終端を読むまでは「止まった」にしない
  (t.procs[0] as { feed: Feed }).feed({ type: "control_request", request_id: "ask-2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  await stopped;
  assert.equal(t.events.filter((e) => e.kind === "ask").length, 1, "止め始めた後の問いは届かない");
  assert.deepEqual(framesOf(t.events), { ...CLOSED, interrupted: [undefined] });
});

// ---- 画面への status の数（turn の始まりに 1 つ） ----

test("codex: turn の始まりの running は 1 つ。発言・問いの答えの後に余分を出さず、次の turn ではまた 1 つ出る", async () => {
  const t = await conversation("codex");
  const running = () => t.events.filter((e) => e.kind === "status").map((e) => ({ state: e.state, permissionMode: e.permissionMode }));
  await t.work();
  assert.deepEqual(running(), [{ state: "running", permissionMode: undefined }]);
  const kinds = t.events.map((e) => e.kind);
  assert.ok(kinds.indexOf("user_message") < kinds.indexOf("status"), "発言 → 始まり の順");
  t.codexAsk!();
  await until(() => t.askBroker.pending().length === 1, "問い");
  t.askBroker.answer(t.askBroker.pending()[0]!.askId, { decision: "allow" }, { kind: "test" });
  await until(() => t.events.some((e) => e.kind === "ask_resolved"), "答え");
  await sleep(20);
  assert.equal(t.sup.state, "busy");
  assert.equal(running().length, 1);
  t.codexNotify!("turn/completed", { threadId: "th-1", turn: { id: "tu-1", status: "completed" } });
  await until(() => t.sup.state === "ready", "turn の終わり");
  await t.sup.send("work");
  await until(() => running().length === 2, "次の turn の始まり");
  await sleep(20);
  assert.equal(running().length, 2);
});

// ---- session の操作（sleep・model の変更） ----

async function manager() {
  const dir = join(ROOT, `r${++seq}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const log = () => {};
  let mgr!: SessionManager;
  const sup = createRemoteControlSupervisor({
    config, log,
    spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
    memoryOf: (name) => mgr.memoryOf(name),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const claude = fakeClaude({ stop: "late" });
  mgr = createSessionManager({
    config, supervisor: sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log, waitMs: 0,
    conversation: { claudePath: process.execPath, driverFactory: claude.factory },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); });
  await mgr.create({ name: "a" });
  await until(() => mgr.list()[0]!.state === "connected", "起動");
  const events = () => mgr.conversationOf!("a")!.hub.page("a", { latest: true }, 400).events;
  assert.equal(await mgr.conversationSend!("a", "work"), true);
  await until(() => framesOf(events()).openTools.length === 3, "道具が動いている");
  assert.equal(mgr.list()[0]!.activity, "working");
  return { mgr, events, claude };
}

test("sleep → wake: 眠った時点で枠が閉じ、中断の印は起きた後も 1 回のまま", async () => {
  const t = await manager();
  await t.mgr.sleep("a");
  assert.deepEqual(framesOf(t.events()), { ...CLOSED, interrupted: [undefined] });
  assert.notEqual(t.mgr.list()[0]!.activity, "working");
  await t.mgr.wake("a");
  await until(() => t.mgr.list()[0]!.state === "connected", "起床");
  assert.deepEqual(framesOf(t.events()), { ...CLOSED, interrupted: [undefined] });
  assert.ok(t.events().some((e) => e.kind === "divider" && e.reason === "wake"));
  assert.notEqual(t.mgr.list()[0]!.activity, "working");
});

test("作業中の model の変更（中断して起こし直す）: 枠が閉じ、中断の印は 1 回、起きた後は待機中", async () => {
  const t = await manager();
  const r = await t.mgr.setModel("a", "opus", { restart: true, interrupt: true });
  assert.equal(r.modelRestarted, true);
  await until(() => t.claude.procs.length === 2 && t.mgr.list()[0]!.state === "connected", "起こし直し");
  const f = framesOf(t.events());
  assert.deepEqual(restOf(f), CLOSED);
  assert.equal(f.interrupted.length, 1);
  assert.notEqual(t.mgr.list()[0]!.activity, "working");
});

// ---- 一時チャット ----

async function tempChat(stop: "exit" | "late") {
  const dir = join(ROOT, `t${++seq}`);
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub: ConversationHub = createConversationHub({ budget });
  const claude = fakeClaude({ stop });
  const temp = createTempChats({
    hub, budget, gateUrl: () => "http://127.0.0.1:1/temp-gate", sandbox: { platform: "linux" }, claudeConfigDir: dir, claudeVersion: async () => "2.1.400",
    launch: async () => ({ ok: true, command: "claude", args: ["--permission-mode", "default"], env: { BANTOU_SESSION_TOKEN: "t" }, cwd: ROOT, options: { kind: "claude", permissionMode: "default", mcpConfig: null, settings: null } }),
    revoke: () => {}, canOpen: () => undefined, mainSend: async () => ({ ok: false, reason: "x" }), driverFactory: claude.factory,
  });
  cleanups.push(() => temp.closeAll());
  const r = await temp.open("p");
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = temp.conversationOf("p#temp")!;
  const events: ConversationEvent[] = [];
  hub.subscribe("p#temp", hub.page("p#temp", { latest: true }, 1).headSeq, hub.epoch, (item) => { if (item.kind !== "partial") events.push(item); });
  assert.equal(await c.supervisor.send("work"), true);
  await until(() => framesOf(events).openTools.length === 3, "道具が動いている");
  return { temp, c, events, claude };
}

test("一時チャットを閉じる: 購読している画面に、枠を閉じる event と中断の印 1 回が届いてから消える", async () => {
  const t = await tempChat("late");
  await t.temp.close("p");
  assert.equal(t.c.supervisor.state, "stopped");
  assert.deepEqual(framesOf(t.events.filter((e) => e.kind !== "resync")), { ...CLOSED, interrupted: [undefined] });
  assert.equal(t.events.filter((e) => e.kind === "status").length, 1, "turn の始まりの status は 1 つ");
  assert.equal(t.temp.conversationOf("p#temp"), undefined);
});

test("一時チャットが途中で落ちる（起こし直さない）: failed になり、枠が閉じ、中断の印が 1 回", async () => {
  const t = await tempChat("exit");
  t.claude.procs[0]!.crash();
  await until(() => t.c.supervisor.state === "failed", "failed");
  const f = framesOf(t.events);
  assert.deepEqual(restOf(f), CLOSED);
  assert.equal(f.interrupted.length, 1);
  assert.equal(t.claude.procs.length, 1);
});
