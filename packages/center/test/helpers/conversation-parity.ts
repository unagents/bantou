/**
 * 会話の管理の比べの台本（Issue #8 の切り替え）。同じ台本を切り替え前の版と今の版に流し、外から見える物だけを返す。
 * 使うのは両方の版に在る口だけ（createClaudeConversation・createCodexConversation・createTempChats と、偽の driver）。process は起こさない。
 * 時間では待たず、event loop を回して落ち着いた所で読む（settle）。長い上限は mock の timer で進める。
 *
 * 答えの取り直し: この file を切り替え前の版（a9c18335）の packages/center/test/helpers/ に写し、packages/center で
 *   node --import tsx -e 'import("./test/helpers/conversation-parity.ts").then(async (m) => console.log(JSON.stringify(await m.capture(), null, 1)))'
 * 出た物を fixtures/conversation-parity.json の develop に入れる。
 */
import { mock } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeConversation } from "../../src/agents/claude/conversation.js";
import { createCodexConversation } from "../../src/agents/codex/conversation.js";
import type { ConversationCreateInput } from "../../src/agents/descriptor.js";
import { createAskBroker } from "../../src/conversation/ask-broker.js";
import { createBufferBudget } from "../../src/conversation/buffer-budget.js";
import { createConversationHub } from "../../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../../src/conversation/process-guard.js";
import { classifyStreamLine } from "../../src/conversation/types.js";
import { createTempChats } from "../../src/temp/temp-chats.js";
import { parseConfig } from "../../src/config.js";
import { createCore } from "../../src/core.js";
import type { ProjectSettings } from "../../src/project-settings.js";
import { createRemoteControlSupervisor } from "../../src/remote-control.js";
import { createSessionTokens } from "../../src/session-auth.js";
import { type SavedSession, type SessionManager } from "../../src/sessions.js";
import { createStartedManager as createSessionManager } from "./started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../../src/store.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-parity-"));
export const cleanup = (): void => rmSync(ROOT, { recursive: true, force: true });
const realTimeout = globalThis.setTimeout;
/** 出す物が出切るまで event loop を回す（時間ではなく回数。mock の timer の時は 0ms の timer も進める） */
let mocked = false;
/** 本物の file の読み書きが残っているか。残る間は落ち着いたと見ない（混んだ機械で、mock の時計だけが先へ進まない様に） */
const readingFiles = (): boolean => process.getActiveResourcesInfo().some((x) => x.startsWith("FSReq"));
const settle = async (turns = 15): Promise<void> => {
  for (let left = turns; left > 0; left = readingFiles() ? Math.max(left, 3) : left - 1) {
    if (mocked) mock.timers.tick(0);
    await new Promise<void>((r) => realTimeout(r, 0));
    await new Promise<void>((r) => setImmediate(r));
  }
};
const deferred = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };

type Exit = { code: number | null; signal: null };
type ClaudeProc = { opts: any; writes: any[]; feed(v: unknown): void; crash(stderr?: string): void; stops: number; alive(): boolean };
type ClaudeFake = {
  /** n 番目の process の initialize: ok（既定）・exit = 答えずに落ちる・error = 断りを返す（process は生きている）・mute = 答えない・gate = release まで答えない */
  init?: (n: number) => "ok" | "exit" | "error" | "mute" | "gate";
  initGate?: Promise<void>;
  /** stop の返りを待たせる */
  stopGate?: (n: number) => Promise<void> | undefined;
  brokenStdin?: () => boolean;
  onUser?: (p: ClaudeProc, text: string, n: number) => void;
};
function fakeClaude(o: ClaudeFake = {}) {
  const procs: ClaudeProc[] = [];
  let pid = 800_000;
  const factory = (d: any): any => {
    let exited: Exit | null = null;
    const feed = (v: unknown) => { if (!exited) d.onLine(classifyStreamLine(v)); };
    const exit = (code: number) => { if (exited) return; exited = { code, signal: null }; d.onExit?.(exited); };
    const p: ClaudeProc = { opts: d, writes: [], feed, crash: (stderr) => { if (stderr) d.onStderr?.(stderr); exit(1); }, stops: 0, alive: () => !exited };
    procs.push(p);
    const n = procs.length;
    return {
      pid: ++pid,
      get exited() { return exited; },
      send: (v: any) => {
        if (exited || o.brokenStdin?.()) return false;
        p.writes.push(v);
        if (v.type === "control_request") {
          const how = v.request.subtype === "initialize" ? (o.init?.(n) ?? "ok") : "ok";
          const reply = (response: object) => setImmediate(() => feed({ type: "control_response", response: { request_id: v.request_id, ...response } }));
          if (how === "exit") setImmediate(() => exit(3));
          else if (how === "error") reply({ subtype: "error", error: "bad config" });
          else if (how === "gate") void o.initGate!.then(() => reply({ subtype: "success", response: {} }));
          else if (how === "ok") reply({ subtype: "success", response: {} });
        }
        if (v.type === "user") {
          const text = typeof v.message.content === "string" ? v.message.content : v.message.content.map((c: any) => c.text ?? c.type).join();
          setImmediate(() => o.onUser?.(p, text, n));
        }
        return true;
      },
      stop: async () => { p.stops++; await (o.stopGate?.(n) ?? new Promise<void>((r) => setImmediate(r))); exit(0); return exited; },
    };
  };
  return { procs, factory };
}
const SID = "sess-1";
const say = {
  init: (p: ClaudeProc) => p.feed({ type: "system", subtype: "init", session_id: SID, model: "m", permissionMode: "default" }),
  text: (p: ClaudeProc, id: string, text: string) => p.feed({ type: "assistant", session_id: SID, parent_tool_use_id: null, message: { id, role: "assistant", content: [{ type: "text", text }] } }),
  tool: (p: ClaudeProc, id: string) => p.feed({ type: "assistant", session_id: SID, parent_tool_use_id: null, message: { id: `m-${id}`, role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: {} }] } }),
  toolResult: (p: ClaudeProc, id: string) => p.feed({ type: "user", session_id: SID, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] } }),
  ask: (p: ClaudeProc, id: string, tool: string, input: unknown, suggestions?: unknown) => p.feed({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input, ...(suggestions ? { permission_suggestions: suggestions } : {}) } }),
  ok: (p: ClaudeProc) => p.feed({ type: "result", subtype: "success", session_id: SID, is_error: false, terminal_reason: "completed", result: "ok" }),
  /** 利用者の中断の result（実物の形。fixtures/conversation/real-interrupt-bash.jsonl） */
  interrupted: (p: ClaudeProc) => p.feed({ type: "result", subtype: "error_during_execution", session_id: SID, is_error: true, terminal_reason: "aborted_tools", errors: ["Request was aborted"] }),
  apiError: (p: ClaudeProc) => p.feed({ type: "result", subtype: "success", session_id: SID, is_error: true, api_error_status: 529, result: "API Error: 529 Overloaded" }),
};

type CodexFake = {
  /** n 番目の process の initialize・thread の答え: ok（既定）・error・timeout */
  init?: (n: number) => "ok" | "error" | "timeout";
  initMs?: number; resumeMs?: number;
  initGate?: Promise<void>;
  stopGate?: (n: number) => Promise<void> | undefined;
  turnGate?: Promise<void>;
  steerGate?: Promise<void>;
  steer?: object;
  /** 追加の発言（turn/steer）ごとの返事。ms = 何 ms 後か（無ければすぐ）、never = 答えない、refused = はっきり断る（走っている turn が無い） */
  steerReply?: (text: string) => { ms?: number; never?: true; refused?: true };
  /** turn/start の答えを何 ms 遅らせるか（turn/started の知らせは、すぐ来る） */
  startReplyMs?: number;
  /** 相手に届いた request を、届いた順に知らせる */
  onCall?: (call: string) => void;
};
function fakeCodex(o: CodexFake = {}) {
  const procs: any[] = [];
  let pid = 810_000;
  let turn = 0;
  const factory = (d: any): any => {
    let exited: Exit | null = null;
    const waiting: ((r: unknown) => void)[] = [];
    const notify = (method: string, params: unknown) => { if (!exited) d.onNotification?.({ method, params }); };
    const exit = (code: number) => { if (exited) return; exited = { code, signal: null }; for (const w of waiting.splice(0)) w({ ok: false, kind: "exited", method: "x" }); d.onExit?.(exited); };
    const p: any = { opts: d, calls: [] as unknown[][], crash: () => exit(1), stops: 0, turnId: null };
    p.ask = () => void d.onServerRequest?.({ id: "a1", method: "item/commandExecution/requestApproval", params: { threadId: "th-1", itemId: "i1", command: "ls", cwd: "/tmp", reason: "見る", proposedExecpolicyAmendment: ["ls"] }, signal: new AbortController().signal });
    p.say = (id: string, t: string) => notify("item/completed", { threadId: "th-1", turnId: p.turnId, item: { type: "agentMessage", id, text: t } });
    /** 発言が無いのに、相手が自分で turn を始める */
    p.begin = (id: string) => { p.turnId = id; notify("turn/started", { threadId: "th-1", turn: { id, status: "inProgress", items: [] } }); };
    p.complete = (status: string) => { const id = p.turnId; p.turnId = null; notify("turn/completed", { threadId: "th-1", turn: { id, status, items: [] } }); };
    /** 子の thread（subagent）の turn の知らせ。親と同じ口に来る */
    p.child = (id: string, status: "inProgress" | "completed" | "failed") => notify(status === "inProgress" ? "turn/started" : "turn/completed", { threadId: "th-child", turn: { id, status, items: [] } });
    p.childSay = (id: string, t: string) => notify("item/completed", { threadId: "th-child", turnId: "tu-c", item: { type: "agentMessage", id, text: t } });
    procs.push(p);
    const n = procs.length;
    const reply = (result: unknown, ms?: number) => new Promise((r) => { waiting.push(r); const f = () => r(exited ? { ok: false, kind: "exited" } : { ok: true, result }); if (ms === undefined) setImmediate(f); else setTimeout(f, ms); });
    const text = (a: any) => a.input.map((x: any) => x.text ?? x.type).join();
    return {
      pid: ++pid, get exited() { return exited; }, pendingCount: 0, incomingCount: 0, request: () => reply({}), notify: () => true,
      initialize: () => {
        const how = o.init?.(n) ?? "ok";
        if (how === "error") return Promise.resolve({ ok: false, kind: "error", method: "initialize", error: { code: -32000, message: "bad config" } });
        if (how === "timeout") return Promise.resolve({ ok: false, kind: "timeout", method: "initialize" });
        return o.initGate ? o.initGate.then(() => reply({})) : reply({}, o.initMs);
      },
      threadStart: (a: any) => { p.calls.push(["threadStart", a]); return reply({ thread: { id: "th-1" } }); },
      threadResume: (a: any) => { p.calls.push(["threadResume", a]); return reply({ thread: { id: "th-1", turns: [] } }, o.resumeMs); },
      turnStart: async (a: any) => {
        p.calls.push(["turnStart", text(a)]);
        o.onCall?.(`turn/start:${text(a)}`);
        p.turnSettings = { model: a.model, approvalPolicy: a.approvalPolicy };
        const id = `tu-${++turn}`;
        await o.turnGate;
        p.turnId = id;
        setImmediate(() => notify("turn/started", { threadId: "th-1", turn: { id, status: "inProgress", items: [] } }));
        return reply({ turn: { id } }, o.startReplyMs);
      },
      turnSteer: async (a: any) => {
        p.calls.push(["turnSteer", text(a)]);
        o.onCall?.(`turn/steer:${text(a)}`);
        const how = o.steerReply?.(text(a));
        if (how?.never) return new Promise((r) => { waiting.push(r); });
        if (how?.ms !== undefined) await new Promise<void>((r) => setTimeout(r, how.ms));
        if (how?.refused) return { ok: false, kind: "error", error: { code: -32600, message: "no active turn" } };
        await o.steerGate; return o.steer ? Promise.resolve(o.steer) : reply({}); },
      turnInterrupt: () => { p.calls.push(["turnInterrupt"]); o.onCall?.("turn/interrupt"); setImmediate(() => p.complete("interrupted")); return reply({}); },
      stop: async () => { p.stops++; await (o.stopGate?.(n) ?? new Promise<void>((r) => setImmediate(r))); exit(0); return exited; },
    };
  };
  return { procs, factory };
}

const who = (r: any): string => [r?.kind, r?.id, r?.label].filter((x) => x !== undefined).join(":");
const brief = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v)).slice(0, 120);
/** hub の event 1 つを 1 行に（時刻・番号・path は見ない） */
const line = (e: any): string => [
  e.kind,
  ...["level", "code", "text", "result", "reason", "state", "decision", "queued", "toolUseId", "outcome", "isError", "attempt", "askId", "type", "toolName", "description"].flatMap((f) => (e[f] === undefined || e[f] === null ? [] : [`${f}=${e[f]}`])),
  ...(e.suggestions !== undefined ? [`suggestions=${brief(e.suggestions)}`] : []),
  ...(e.kind === "ask" && e.input !== undefined ? [`input=${brief(e.input)}`] : []),
  ...(e.kind === "tool_result" ? [`content=${brief(e.content)}`] : []),
  ...(e.from ? [`from=${who(e.from)}`] : []),
  ...(e.by ? [`by=${who(e.by)}`] : []),
  ...(e.attachments ? [`attachments=${e.attachments.map((a: any) => a.id).join()}`] : []),
].join(" ");
/** 送った発言の記録（起こし直した時の履歴の元）。uuid は在るかだけを見る */
const sentLog = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((e) => `text=${e.text} files=${e.files.join()} from=${who(e.from)}${e.uuid ? " uuid" : ""}${e.thread ? ` thread=${e.thread}` : ""}${e.sid ? ` sid=${e.sid}` : ""}`) : [];

let seq = 0;
function setup(kind: "claude" | "codex", overrides: object, extra: Partial<ConversationCreateInput> & { first?: string } = {}) {
  const base = join(ROOT, `g${++seq}`);
  mkdirSync(join(base, "sd", "attachments"), { recursive: true });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "s", hub });
  const states: string[] = [];
  const calls: string[] = [];
  const { first, ...rest } = extra;
  const s = (kind === "claude" ? createClaudeConversation : createCodexConversation)({
    session: "s", askBroker: broker, guard, hub, budget, cwd: ROOT, env: { HOME: base, CODEX_HOME: join(base, "codex") }, permissionMode: "default",
    sessionDir: join(base, "sd"), addDirs: () => [],
    ...(first ? { firstMessage: { text: first }, onFirstMessage: (x: boolean) => calls.push(`first:${x}`) } : {}),
    onStateChange: (a, b, c) => states.push(`${b}>${a}${c ? `(${c})` : ""}`), onRestart: (i) => calls.push(`restart:${i.attempt}`), onSessionId: (i) => calls.push(`id:${i}`), log: () => {},
    overrides, ...rest,
  } as ConversationCreateInput);
  const view = () => ({ state: s.state, restarts: s.restarts, inputLocked: s.inputLocked, locked: guard.readLock("s") !== null, states, calls, events: hub.page("s", { latest: true }, 400).events.map(line), sentLog: sentLog(join(base, "sd", "sent-messages.jsonl")) });
  return { s, hub, broker, guard, view, base };
}
const claude = (o: ClaudeFake = {}, extra: Parameters<typeof setup>[2] = {}) => { const f = fakeClaude(o); return { f, ...setup("claude", { claudePath: process.execPath, driverFactory: f.factory }, extra) }; };
const codex = (o: CodexFake = {}, extra: Parameters<typeof setup>[2] = {}) => { const f = fakeCodex(o); return { f, ...setup("codex", { codexPath: "codex", codexDriverFactory: f.factory }, extra) }; };
const working = (p: ClaudeProc, text: string) => { say.init(p); say.tool(p, `t-${text}`); };
const wrote = (p: ClaudeProc) => p.writes.map((w) => (w.type === "user" ? "user" : w.type === "control_response" ? "answer" : w.request?.subtype));
const image = (base: string) => {
  const path = join(base, "sd", "attachments", "a.png");
  writeFileSync(path, Buffer.alloc(3_000_000, 7));
  return [{ ref: { id: "a.png", name: "a.png", mimeType: "image/png" }, path, image: { mediaType: "image/png", data: "AAAA" } }];
};
/** mock の timer で時間を進めながら、p が決まるまで回す。決まった時の秒数を返す。 */
async function elapse<T>(p: Promise<T>, maxSec = 200): Promise<{ value: T; sec: number }> {
  let done: { value: T } | null = null;
  void p.then((value) => { done = { value }; });
  for (let sec = 0; sec <= maxSec; sec++) {
    await settle(3);
    if (done) return { value: (done as { value: T }).value, sec };
    mock.timers.tick(1000);
  }
  throw new Error("elapse: 決まらない");
}
const withMockTimers = async <T>(f: () => Promise<T>): Promise<T> => {
  mock.timers.enable({ apis: ["setTimeout"] });
  mocked = true;
  try { return await f(); } finally { mocked = false; mock.timers.reset(); }
};
const temp = (o: ClaudeFake, extra: object = {}) => {
  const f = fakeClaude(o);
  const budget = createBufferBudget({ epoch: "ep" });
  const hub = createConversationHub({ budget });
  const events: string[] = [];
  const chats = createTempChats({
    hub, budget, gateUrl: () => "http://127.0.0.1:1/temp-gate", sandbox: { platform: "linux" }, claudeConfigDir: join(ROOT, `t${++seq}`), claudeVersion: async () => "2.1.400",
    launch: async () => ({ ok: true, command: "claude", args: ["--permission-mode", "default"], env: { BANTOU_SESSION_TOKEN: "t" }, cwd: ROOT, options: { kind: "claude", permissionMode: "default", mcpConfig: null, settings: null } }),
    revoke: () => {}, canOpen: () => undefined, mainSend: async () => ({ ok: false, reason: "x" }), driverFactory: f.factory, ...extra,
  } as Parameters<typeof createTempChats>[0]);
  const watch = () => hub.subscribe("p#temp", hub.page("p#temp", { latest: true }, 1).headSeq, hub.epoch, (e) => { if (e.kind !== "partial" && e.kind !== "resync") events.push(line(e)); });
  return { f, hub, chats, events, watch };
};
/**
 * Codex の会話を、mock の時計で時間を刻んで動かす。相手に届いた request（wire）と、画面に出た文（screen）を、出た時刻つきで返す。
 * 作業中の turn（発言 "zero"）が 1 つ在る所から始め、その時を 0 ms とする。sent = 発言が渡ったか・中断（stop）が届いたか（null = 返っていない）。
 */
const timed = (o: CodexFake, script: (x: { t: ReturnType<typeof codex>; p: any; wait: (ms: number) => Promise<void>; send: (text: string) => void; stop: () => void }) => Promise<void>, idle = false) => withMockTimers(async () => {
  let now = 0;
  let on = false;
  const wire: string[] = [];
  const t = codex({ ...o, onCall: (c) => { if (on) wire.push(`${now}ms ${c}`); } });
  const screen: string[] = [];
  t.hub.subscribe("s", 0, t.hub.epoch, (e) => { if (on && (e.kind === "assistant_block" || e.kind === "user_message" || (e.kind === "turn_end"))) screen.push(`${now}ms ${e.kind}${"text" in e ? `:${e.text}` : e.kind === "turn_end" ? `:${e.result}` : ""}`); });
  // 準備と最初の turn の間だけ、時計を進めて答えを受ける
  const wait = async (ms: number) => { for (let i = 0; i < ms; i += 100) { now += 100; mock.timers.tick(100); await settle(2); } };
  const started = t.s.start(); await settle(); await started;
  if (!idle) { void t.s.send("zero"); await settle(); await wait(o.startReplyMs ?? 0); now = 0; }
  on = true;
  const sent: Record<string, boolean | null> = {};
  const send = (text: string) => { sent[text] = null; void t.s.send(text).then((ok) => { sent[text] = ok; }); };
  const stop = () => { sent["(中断)"] = null; void t.s.interrupt().then((r) => { sent["(中断)"] = r.ok; }); };
  await script({ t, p: t.f.procs[0], wait, send, stop });
  await settle();
  const r = { wire, screen, sent: { ...sent }, state: t.s.state };
  on = false;
  await Promise.all([t.s.stop(), (async () => { await wait(200); })()]);
  return r;
});
/** 操作の結果: 落ち着くまでに返ったか（相手の返事を待たずに返るか）と、その中身 */
const op = (p: Promise<any>) => { const o: { returned: boolean; r?: unknown } = { returned: false }; void p.then((r) => { o.returned = true; o.r = r === undefined ? "done" : { ok: r.ok, kind: r.kind }; }); return o; };
/** 会話の session を、center の session の管理を通して動かす（モデルの変更・眠りなど） */
async function managed(agent: "claude" | "codex") {
  const dir = join(ROOT, `m${++seq}`);
  const log = () => {};
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  let mgr!: SessionManager;
  const tui = createRemoteControlSupervisor({
    config, log, spawnImpl: () => { throw new Error("端末の道の起動はしない"); }, memoryOf: (name) => mgr.memoryOf(name),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/center"] },
  });
  const c = fakeClaude({ onUser: working });
  const x = fakeCodex();
  // codex の実行 file の確かめ（--version）は、版を答えるだけの偽の codex で通す。本物の codex は探さない
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${path}`;
  mgr = createSessionManager({
    config, supervisor: tui, store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log), centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log), log, waitMs: 0,
    conversation: { claudePath: process.execPath, driverFactory: c.factory, codexPath: "codex", codexDriverFactory: x.factory, env: { HOME: dir, CODEX_HOME: join(dir, "codex") } },
  } as Parameters<typeof createSessionManager>[0]);
  await mgr.create({ name: "a", ...(agent === "codex" ? { agent: "codex" } : {}) });
  await settle();
  const events = () => mgr.conversationOf!("a")!.hub.page("a", { latest: true }, 400).events.map(line);
  return { mgr, events, info: () => { const s = mgr.list()[0]!; return { state: s.state, activity: s.activity, sleeping: s.sleeping }; }, done: async () => { process.env.PATH = path; await mgr.stop("a").catch(() => {}); await tui.shutdown(); } };
}

export const scenarios: Record<string, () => Promise<unknown>> = {
  // ---- 落ちた後の起こし直し（Claude） ----
  "A1 中断した次の turn の途中で落ちる": async () => {
    const t = claude({ onUser: working });
    await t.s.start(); await t.s.send("one"); await settle();
    const interrupted = (await t.s.interrupt()).ok; say.interrupted(t.f.procs[0]!); await settle();
    await t.s.send("two"); await settle(); t.f.procs[0]!.crash(); await settle();
    const again = await t.s.send("three"); await settle();
    return { interrupted, again, procs: t.f.procs.length, ...t.view() };
  },
  "A2 中断した後の待機中に落ちる": async () => {
    const t = claude({ onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); await t.s.interrupt(); say.interrupted(t.f.procs[0]!); await settle();
    t.f.procs[0]!.crash(); await settle();
    const again = await t.s.send("two"); await settle();
    return { again, procs: t.f.procs.length, ...t.view() };
  },
  "A3 API の error の turn の次の turn の途中で落ちる": async () => {
    const t = claude({ onUser: (p, x) => { if (x === "one") { say.init(p); say.apiError(p); } else working(p, x); } });
    await t.s.start(); await t.s.send("one"); await settle(); await t.s.send("two"); await settle(); t.f.procs[0]!.crash(); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "A4 普通の turn の途中で落ちる": async () => {
    const t = claude({ onUser: (p, x) => { if (x === "one") { say.init(p); say.text(p, "a", "x"); say.ok(p); } else working(p, x); } });
    await t.s.start(); await t.s.send("one"); await settle(); await t.s.send("two"); await settle(); t.f.procs[0]!.crash(); await settle();
    return { procs: t.f.procs.length, resume: t.f.procs[1]?.opts.stream?.resume, ...t.view() };
  },
  "A5 stderr に認証の文が在って落ちる": async () => {
    const t = claude({ onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash("MCP server foo: invalid api key\n"); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "B1 2 回落ちる": async () => {
    const t = claude({ onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); await settle(); await t.s.send("two"); await settle(); t.f.procs[1]!.crash(); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "B2 起こし直しの子が initialize の前に落ちる": async () => {
    const t = claude({ init: (n) => (n === 2 ? "exit" : "ok"), onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "B3 最初の起動で落ちる": async () => {
    const t = claude({ init: () => "exit" }, { first: "go" });
    const r = await t.s.start(); await settle();
    return { ok: r.ok, reason: (r as { reason?: string }).reason, procs: t.f.procs.length, ...t.view() };
  },
  "B4 resume の起動で毎回落ちる": async () => {
    const t = claude({ init: () => "exit" }, { first: "go", resumeSessionId: "old-1" });
    const r = await t.s.start(); await settle();
    return { ok: r.ok, reason: (r as { reason?: string }).reason, ...t.view() };
  },
  "B5 resume の起動が 1 回目だけ落ちる": async () => {
    const t = claude({ init: (n) => (n === 1 ? "exit" : "ok") }, { first: "go", resumeSessionId: "old-1" });
    const r = await t.s.start(); await settle();
    return { ok: r.ok, reason: (r as { reason?: string }).reason, left: t.f.procs.filter((p) => p.alive()).length, ...t.view() };
  },
  // ---- 発言の順・数 ----
  "C1 続けて 4 つ送る": async () => {
    const t = claude({ onUser: (p, x) => { say.init(p); say.text(p, `m-${x}`, `re ${x}`); say.ok(p); } });
    await t.s.start(); const sent = await Promise.all(["a", "b", "c", "d"].map((x) => t.s.send(x))); await settle();
    return { sent, got: t.f.procs[0]!.writes.filter((w) => w.type === "user").map((w) => w.message.content), ...t.view() };
  },
  "C2 同じ tick で送って中断する": async () => {
    const t = claude();
    await t.s.start(); const a = t.s.send("x"); const b = t.s.interrupt(); const r = [await a, (await b).ok]; await settle();
    return { r, wrote: wrote(t.f.procs[0]!), state: t.s.state };
  },
  "C3 画像つきで送ってすぐ中断する": async () => {
    const t = claude();
    await t.s.start(); const a = t.s.send("見て", undefined, image(t.base) as never); await new Promise((r) => setImmediate(r)); const b = t.s.interrupt(); const r = [await a, (await b).ok]; await settle();
    return { r, wrote: wrote(t.f.procs[0]!), state: t.s.state };
  },
  "C4 画像つきで送ってすぐ止める": async () => {
    const t = claude();
    await t.s.start(); const a = t.s.send("見て", undefined, image(t.base) as never); await t.s.stop(); const sent = await a; await settle();
    return { sent, wrote: wrote(t.f.procs[0]!), events: t.view().events, state: t.s.state };
  },
  "C5 起こし直しの最中に送る": async () => {
    const gate = deferred();
    const t = claude({ init: (n) => (n === 2 ? "gate" : "ok"), initGate: gate.p, onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); await settle();
    const during = await t.s.send("two"); gate.go(); await settle(); const after = await t.s.send("three"); await settle();
    return { during, after, got: t.f.procs.map((p) => p.writes.filter((w) => w.type === "user").map((w) => w.message.content)), ...t.view() };
  },
  "C6 送った直後に落ちる": async () => {
    const t = claude({ onUser: (p) => p.crash() }, { resumeSessionId: SID });
    await t.s.start(); const sent = await t.s.send("one"); await settle();
    return { sent, procs: t.f.procs.length, ...t.view() };
  },
  "C7 入力口が壊れている": async () => {
    let broken = false;
    const t = claude({ brokenStdin: () => broken });
    await t.s.start(); broken = true; const sent = await t.s.send("one"); await settle();
    return { sent, ...t.view() };
  },
  "C8 同じ tick でモデルを変えて送り、また変える": async () => {
    const t = claude();
    await t.s.start(); const r = [t.s.setModel("m1"), t.s.send("x"), t.s.setModel("m2")]; await Promise.all(r); await settle();
    return { wrote: t.f.procs[0]!.writes.map((w) => (w.type === "user" ? "user" : `${w.request?.subtype}${w.request?.model ? `:${w.request.model}` : ""}`)) };
  },
  // ---- 許可の問い ----
  "D1 承認を待つ間に止める": async () => {
    const t = claude({ onUser: (p, x) => { working(p, x); say.ask(p, "q1", "Bash", { command: "ls" }); } });
    await t.s.start(); await t.s.send("one"); await settle(); const waiting = t.broker.pending().length; await t.s.stop(); await settle();
    return { waiting, left: t.broker.pending().length, wrote: wrote(t.f.procs[0]!), ...t.view() };
  },
  "D2 承認を待つ間に落ちる": async () => {
    const t = claude({ onUser: (p, x) => { working(p, x); say.ask(p, "q1", "Bash", { command: "ls" }); } });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); await settle();
    return { left: t.broker.pending().length, ...t.view() };
  },
  "D3 承認・今後も許可・回答・計画・書き換え・拒否の返事": async () => {
    const sg = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls" }], behavior: "allow", destination: "localSettings" }];
    const t = claude({ onUser: (p) => {
      say.init(p); say.ask(p, "q1", "Bash", { command: "ls" }, sg); say.ask(p, "q2", "AskUserQuestion", { questions: [{ question: "どれ" }] }); say.ask(p, "q3", "ExitPlanMode", { plan: "p" }, sg);
      say.ask(p, "q4", "Edit", { f: 1 }); say.ask(p, "q5", "Bash", { command: "rm" }); say.ask(p, "q6", "AskUserQuestion", { questions: [] });
    } });
    await t.s.start(); await t.s.send("one"); await settle();
    const by = { kind: "web" };
    const r = [
      t.broker.answer("q1", { decision: "allow", remember: true }, by), t.broker.answer("q2", { decision: "answer", answers: { どれ: ["A", "B"], x: "C" } }, by), t.broker.answer("q3", { decision: "allow" }, by),
      t.broker.answer("q4", { decision: "allow", updatedInput: { f: 2 } }, by), t.broker.answer("q5", { decision: "deny", message: "だめ" }, by), t.broker.answer("q6", { decision: "answer", answers: {} }, by),
    ];
    await settle();
    return { r, replies: t.f.procs[0]!.writes.filter((w) => w.type === "control_response").map((w) => w.response), state: t.s.state };
  },
  "D4 道具の行と同じ塊で来た問い": async () => {
    const t = claude({ onUser: (p) => say.init(p) });
    await t.s.start(); await t.s.send("one"); await settle();
    say.text(t.f.procs[0]!, "m1", "実行する"); say.tool(t.f.procs[0]!, "t1"); say.ask(t.f.procs[0]!, "q1", "Bash", {}); await settle();
    return { events: t.view().events };
  },
  "D5 道具の行と問いが同じ塊で来てすぐ落ちる": async () => {
    const t = claude({ onUser: (p) => say.init(p) });
    await t.s.start(); await t.s.send("one"); await settle();
    const p = t.f.procs[0]!; say.tool(p, "t1"); say.ask(p, "q1", "Bash", {}); p.crash(); await settle();
    return { left: t.broker.pending().length, ...t.view() };
  },
  "D6 道具の行と問いが同じ塊で来てすぐ止める": async () => {
    const t = claude({ onUser: (p) => say.init(p) });
    await t.s.start(); await t.s.send("one"); await settle();
    const p = t.f.procs[0]!; say.tool(p, "t1"); say.ask(p, "q1", "Bash", {}); await t.s.stop(); await settle();
    return { left: t.broker.pending().length, ...t.view() };
  },
  "D7 Codex 追加の発言の答えを待つ間の問い": async () => {
    const gate = deferred();
    const t = codex({ steerGate: gate.p });
    await t.s.start(); await t.s.send("one"); await settle();
    const sending = [t.s.send("two"), t.s.send("three")]; await settle();
    t.f.procs[0].ask(); await settle();
    const waiting = t.broker.pending().length; // 追加の発言の答えは、この問いに答えるまで来ない
    if (waiting) t.broker.answer(t.broker.pending()[0]!.askId, { decision: "allow" }, { kind: "web" });
    await settle(); gate.go(); const sent = await Promise.all(sending); await settle();
    return { waiting, sent, requests: t.f.procs[0].calls.slice(1), left: t.broker.pending().length, state: t.s.state };
  },
  // ---- 止める ----
  "E1 作業中に止め、止まる前に turn が終わる": async () => {
    const gate = deferred();
    const t = claude({ stopGate: () => gate.p, onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); const stopped = t.s.stop(); await settle();
    const p = t.f.procs[0]!; say.toolResult(p, "t-one"); say.text(p, "m9", "終わった"); say.ok(p); await settle(); gate.go(); await stopped;
    return t.view();
  },
  "E2 起動の途中で止める": async () => {
    const t = claude({ init: () => "mute" }, { first: "go" });
    const started = t.s.start(); await settle(); await t.s.stop(); const r = await started; await settle();
    return { r, left: t.f.procs.filter((p) => p.alive()).length, ...t.view() };
  },
  "E3 start と同じ tick で止める": async () => {
    const t = claude();
    const started = t.s.start(); const stopped = t.s.stop(); const r = await started; await stopped; await settle();
    return { r, left: t.f.procs.filter((p) => p.alive()).length, ...t.view() };
  },
  "E4 起こし直しの initialize の前に止める": async () => {
    const t = claude({ init: (n) => (n === 2 ? "mute" : "ok"), onUser: working });
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); await settle(); await t.s.stop(); await settle();
    return { left: t.f.procs.filter((p) => p.alive()).length, ...t.view() };
  },
  // ---- 相手の返事を待つ発言が在る間の操作（中断・停止・モデルの変更は、待たずに返る） ----
  ...Object.fromEntries((["追加の発言", "最初の発言"] as const).flatMap((which) => [1, 2, 3].flatMap((n) => (["中断", "停止", "モデルの変更"] as const).map((what) => [
    `O Codex ${which} ${n} つの返事が来ない間の${what}`,
    async () => {
      const gate = deferred();
      const t = codex(which === "追加の発言" ? { steerGate: gate.p } : { turnGate: gate.p });
      await t.s.start();
      if (which === "追加の発言") { await t.s.send("zero"); await settle(); }
      const sending = Array.from({ length: n }, (_, i) => t.s.send(`m${i + 1}`)); await settle();
      const o = op(what === "中断" ? t.s.interrupt() : what === "停止" ? t.s.stop() : t.s.setModel("other")); await settle();
      const during = { ...o, requests: t.f.procs[0].calls.slice(1) };
      gate.go(); const sent = await Promise.all(sending); await settle();
      return { during, after: o, sent, requests: t.f.procs[0].calls.slice(1), state: t.s.state };
    },
  ] as const)))),
  ...Object.fromEntries([1, 2, 3].flatMap((n) => (["中断", "停止", "モデルの変更"] as const).map((what) => [
    `O Claude 作業中に発言 ${n} つを送ってすぐの${what}`,
    async () => {
      const t = claude({ onUser: (p, x) => { if (x === "zero") working(p, x); } });
      await t.s.start(); await t.s.send("zero"); await settle();
      const sending = Array.from({ length: n }, (_, i) => t.s.send(`m${i + 1}`));
      const o = op(what === "中断" ? t.s.interrupt() : what === "停止" ? t.s.stop() : t.s.setModel("other")); await settle();
      return { ...o, sent: await Promise.all(sending), wrote: wrote(t.f.procs[0]!), state: t.s.state };
    },
  ] as const))),
  // ---- 追加の発言の返事が来ないまま turn が終わった後の、次の発言（Codex。時刻つき） ----
  ...Object.fromEntries([1, 2, 3].map((n) => [`Q 追加の発言 ${n} つに答えないまま turn が終わった後の、次の発言 2 つ`, () => timed({ steerReply: () => ({ never: true }) }, async ({ p, wait, send }) => {
    for (let i = 1; i <= n; i++) send(`m${i}`);
    await settle(); p.complete("completed"); await settle();
    send("next"); send("next2"); await wait(4000);
  })])),
  ...Object.fromEntries((["断り", "受けた"] as const).flatMap((what) => [200, 1000, 3000].map((ms) => [`Q turn が終わった ${ms} ms 後に「${what}」の返事が来る`, () => timed({ steerReply: (x) => (x === "m1" ? { ms, ...(what === "断り" ? { refused: true as const } : {}) } : {}) }, async ({ p, wait, send }) => {
    send("m1"); await settle(); p.complete("completed"); await settle();
    send("next"); await wait(4000);
  })]))),
  "Q 断りの返事が逆の順に来る": () => timed({ steerReply: (x) => (x === "next" ? {} : { ms: { m1: 300, m2: 200, m3: 100 }[x]!, refused: true }) }, async ({ p, wait, send }) => {
    send("m1"); send("m2"); send("m3"); await settle(); p.complete("completed"); await settle();
    send("next"); await wait(4000);
  }),
  "Q 1 つ目に答えず、後の 2 つの断りが逆の順に来る": () => timed({ steerReply: (x) => (x === "next" ? {} : x === "m1" ? { never: true } : { ms: { m2: 400, m3: 100 }[x]!, refused: true }) }, async ({ p, wait, send }) => {
    send("m1"); send("m2"); send("m3"); await settle(); p.complete("completed"); await settle();
    send("next"); await wait(4000);
  }),
  ...Object.fromEntries(["m1", "m2", "m3"].map((one) => [`Q 作業中の追加の発言 3 つのうち ${one} だけ断られる`, () => timed({ steerReply: (x) => (x === one ? { refused: true } : {}) }, async ({ wait, send }) => {
    send("m1"); send("m2"); send("m3"); await settle(); await wait(3000);
  })])),
  // ---- turn/start の答えが遅い間（turn/started の知らせは来ている） ----
  ...Object.fromEntries([200, 1000, 3000].map((ms) => [`Q turn/start の答えが ${ms} ms 遅れる間の追加の発言と画面の文`, () => timed({ startReplyMs: ms }, async ({ p, wait, send }) => {
    send("first"); await settle(); send("more"); await settle();
    p.say("a1", "途中の文"); await settle(); await wait(3500);
  }, true)])),
  // ---- 同じ tick の発言と中断 ----
  ...Object.fromEntries([2, 3].flatMap((n) => [false, true].map((idle) => [`Q ${idle ? "待機中" : "作業中"}に同じ tick で発言 ${n} つと中断を頼む`, () => timed({}, async ({ wait, send, stop }) => {
    for (let i = 1; i <= n; i++) send(`m${i}`);
    stop(); await settle(); await wait(500);
  }, idle)]))),
  // ---- 中断の後に、前に頼んだ発言が新しい turn で走らない ----
  "Q 追加の発言のすぐ後に中断し、その後で断りが来る": () => timed({ steerReply: () => ({ ms: 300, refused: true }) }, async ({ wait, send, stop }) => {
    send("m1"); stop(); await settle(); await wait(3000);
  }),
  "Q 返事を待つ発言が在る間に相手が自分で turn を始め、中断する": () => timed({ steerReply: (x) => (x === "m1" ? { never: true } : {}) }, async ({ p, wait, send, stop }) => {
    send("m1"); await settle(); p.complete("completed"); await settle();
    send("next"); await wait(500); p.begin("tu-self"); await settle(); stop(); await settle(); await wait(3000);
  }),
  // 走る turn が無く、次の発言が前の返事を待っている所で中断する（1 つ目の返事: 来ない / 中断の後に断り）
  ...Object.fromEntries((["来ない", "断り"] as const).map((what) => [`Q 次の発言が返事を待つ間に中断し、1 つ目の返事は${what === "断り" ? "中断の後に断りで来る" : "来ない"}`, () => timed({ steerReply: (x) => (x === "m1" ? (what === "断り" ? { ms: 1000, refused: true } : { never: true }) : {}) }, async ({ p, wait, send, stop }) => {
    send("m1"); await settle(); p.complete("completed"); await settle();
    send("next"); send("next2"); await wait(500); stop(); await settle(); await wait(500); send("after"); await settle(); await wait(3000);
  })])),
  "Q 追加の発言に答えない turn を中断した後の、次の発言": () => timed({ steerReply: (x) => (x === "m1" ? { never: true } : {}) }, async ({ wait, send, stop }) => {
    send("m1"); await settle(); stop(); await settle(); send("next"); await settle(); await wait(3000);
  }),
  // ---- 許可の問いを待つ間の操作（Codex） ----
  ...Object.fromEntries((["停止", "落ち", "中断", "モデルの変更", "発言の後の中断"] as const).map((what) => [
    `O Codex 問いを待つ間の${what}`,
    async () => {
      const t = codex();
      await t.s.start(); await t.s.send("zero"); await settle(); t.f.procs[0].ask(); await settle();
      const waiting = t.broker.pending().length;
      if (what === "発言の後の中断") void t.s.send("m1");
      const o = what === "落ち" ? (t.f.procs[0].crash(), undefined) : op(what === "停止" ? t.s.stop() : what === "モデルの変更" ? t.s.setModel("other") : t.s.interrupt());
      await settle();
      return { waiting, ...(o ?? {}), left: t.broker.pending().length, requests: t.f.procs[0].calls.slice(1), ...t.view() };
    },
  ] as const)),
  // ---- 起動の準備の間の操作 ----
  ...Object.fromEntries((["claude", "codex"] as const).flatMap((kind) => (["中断", "モデルの変更", "権限の変更"] as const).map((what) => [
    `O ${kind} 起動の準備の間の${what}`,
    async () => {
      const gate = deferred();
      const t = kind === "claude" ? claude({ init: () => "gate", initGate: gate.p }) : codex({ initGate: gate.p });
      const started = t.s.start(); await settle();
      const o = op(what === "中断" ? t.s.interrupt() : what === "モデルの変更" ? t.s.setModel("other") : t.s.setPermissionMode("plan")); await settle();
      const during = { ...o };
      gate.go(); const r = await started; await settle(); await t.s.send("m1"); await settle();
      const p = t.f.procs[0]!;
      return { during, started: r.ok, wrote: kind === "claude" ? wrote(p as ClaudeProc) : (p as any).calls.slice(1), settings: kind === "codex" ? (p as any).turnSettings : undefined, state: t.s.state };
    },
  ] as const))),
  "O claude 待機中の中断": async () => { const t = claude(); await t.s.start(); const o = op(t.s.interrupt()); await settle(); return { ...o, wrote: wrote(t.f.procs[0]!) }; },
  "O codex 待機中の中断": async () => { const t = codex(); await t.s.start(); const o = op(t.s.interrupt()); await settle(); return { ...o, requests: t.f.procs[0].calls.slice(1) }; },
  // ---- 作業中のモデルの変更（中断して起こし直す）・眠りと起床（session の管理を通す） ----
  ...Object.fromEntries((["claude", "codex"] as const).flatMap((agent) => (["モデルの変更", "眠りと起床", "停止と起動"] as const).map((what) => [
    `M ${agent} 作業中の${what}`,
    async () => {
      const t = await managed(agent);
      await t.mgr.conversationSend!("a", "one"); await settle();
      if (what === "モデルの変更") await t.mgr.setModel("a", agent === "claude" ? "haiku" : "gpt-5.4", { restart: true, interrupt: true });
      else if (what === "眠りと起床") { await t.mgr.sleep("a"); await settle(); await t.mgr.wake("a"); }
      else { await t.mgr.stop("a"); await settle(); await t.mgr.start("a"); }
      await settle();
      const r = { ...t.info(), events: t.events() };
      await t.done();
      return r;
    },
  ] as const))),
  // ---- 起動の形 ----
  "F1 実行 file が裸の名前": async () => {
    const f = fakeClaude();
    const t = setup("claude", { driverFactory: f.factory }, { launch: { command: "claude", args: ["--permission-mode", "default"] } });
    const r = await t.s.start();
    return { r, path: f.procs.map((p) => p.opts.claudePath), state: t.s.state };
  },
  "F2 Claude の起動の引数・env・止める段": async () => {
    const f = fakeClaude();
    const args = ["--remote-control", "s", "--permission-mode", "acceptEdits", "--model", "opus", "--append-system-prompt", "指示", "--plugin-dir", "/a", "--plugin-dir", "/b", "--mcp-config", '{"mcpServers":{}}', "--settings", '{"statusLine":{},"hooks":{}}', "--continue", "--", "x"];
    const t = setup("claude", { driverFactory: f.factory }, { launch: { command: process.execPath, args, options: { kind: "claude", permissionMode: "acceptEdits", model: "opus", appendSystemPrompt: "指示", pluginDirs: ["/a", "/b"], mcpConfig: { mcpServers: {} }, settings: { statusLine: {}, hooks: {} } } }, resumeSessionId: "old-9", env: { A: "1", UNDEF: undefined, CLAUDE_CODE_OAUTH_TOKEN: "x" } });
    await t.s.start();
    const o = f.procs[0]!.opts;
    const stream = Object.fromEntries(Object.entries(o.stream).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
    return { path: o.claudePath === process.execPath, cwd: o.cwd === ROOT, env: Object.keys(o.env).filter((k) => o.env[k] !== undefined), stream, prefixArgs: o.prefixArgs ?? null, termMs: o.closeGraceMs ?? 5000, killMs: o.killGraceMs ?? 3000 };
  },
  // ---- Codex ----
  "G1 Codex 続けて 4 つ送る": async () => {
    const gate = deferred();
    const t = codex({ turnGate: gate.p });
    await t.s.start(); const sending = ["a", "b", "c", "d"].map((x) => t.s.send(x)); await settle(); gate.go(); const sent = await Promise.all(sending); await settle(); t.f.procs[0].complete("completed"); await settle();
    return { sent, requests: t.f.procs[0].calls.slice(1), ...t.view() };
  },
  "G2 Codex 2 回落ちる": async () => {
    const t = codex();
    await t.s.start(); await t.s.send("one"); await settle(); t.f.procs[0].crash(); await settle(); await t.s.send("two"); await settle(); t.f.procs[1].crash(); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "G3 Codex 中断した次の turn で落ちる": async () => {
    const t = codex();
    await t.s.start(); await t.s.send("one"); await settle(); await t.s.interrupt(); await settle(); await t.s.send("two"); await settle(); t.f.procs[0].crash(); await settle();
    return { procs: t.f.procs.length, ...t.view() };
  },
  "G4 Codex 追加の発言がはっきり断られる": async () => {
    const t = codex({ steer: { ok: false, kind: "error", error: { code: -32600, message: "no active turn" } } });
    await t.s.start(); await t.s.send("one"); await settle(); const sent = await t.s.send("two"); await settle();
    return { sent, requests: t.f.procs[0].calls.slice(1), ...t.view() };
  },
  "G5 Codex 追加の発言の答えが来ない": async () => {
    const t = codex({ steer: { ok: false, kind: "timeout", method: "turn/steer" } });
    await t.s.start(); await t.s.send("one"); await settle(); const sent = await t.s.send("two"); await settle();
    return { sent, requests: t.f.procs[0].calls.slice(1), ...t.view() };
  },
  "G6 Codex の起動の引数・env・止める段": async () => {
    const args = ["-C", "/w", "-m", "gpt-5", "-s", "workspace-write", "-a", "on-request", "-c", "tui.x=1", "-c", "shell_environment_policy.filters={}", "-c", 'developer_instructions="d"', "-c", "mcp_servers.bantou={}", "--", "指示"];
    const t = codex({}, { launch: { command: "codex", args, options: { kind: "codex", model: "gpt-5", config: ["shell_environment_policy.filters={}", 'developer_instructions="d"', "mcp_servers.bantou={}"] } }, resumeSessionId: "th-1", addDirs: () => ["/ref"], env: { A: "1", CODEX_HOME: "/none" } });
    await t.s.start();
    const o = t.f.procs[0].opts;
    const [method, p] = t.f.procs[0].calls[0] as [string, Record<string, unknown>];
    return { path: o.codexPath, extraArgs: o.extraArgs, prefixArgs: o.prefixArgs ?? null, env: Object.keys(o.env), method, params: { model: p.model, approvalPolicy: p.approvalPolicy, sandbox: p.sandbox, threadId: p.threadId, cwd: p.cwd === ROOT, config: p.config }, termMs: o.closeGraceMs ?? 5000, killMs: o.killGraceMs ?? 3000 };
  },
  "G7 Codex 最初の発言の答えの前の入力": async () => {
    const gate = deferred();
    const t = codex({ turnGate: gate.p }, { first: "go" });
    await t.s.start(); await settle(); const before = t.s.inputLocked; gate.go(); await settle();
    return { before, ...t.view() };
  },
  "G8 Codex の起動の失敗": async () => {
    const t = codex({ init: () => "error" });
    const r = await t.s.start(); await settle();
    return { ok: r.ok, reason: (r as { reason?: string }).reason, ...t.view() };
  },
  // ---- 失敗の知らせの数（止めない・失敗が決まって子を止めている間に利用者が止める） ----
  ...Object.fromEntries((["claude", "codex"] as const).flatMap((kind) => (["起動", "起こし直し"] as const).flatMap((what) => [false, true].map((stopped) => [
    `N ${kind} ${what}の失敗${stopped ? "の間に止める" : ""}`,
    async () => {
      const gate = deferred();
      const bad = what === "起動" ? 1 : 2;
      const common = { stopGate: (n: number) => (n === bad ? gate.p : undefined) };
      const t = kind === "claude" ? claude({ ...common, init: (n) => (n === bad ? "error" : "ok"), onUser: working }) : codex({ ...common, init: (n) => (n === bad ? "error" : "ok") });
      const started = t.s.start();
      if (what === "起こし直し") { await started; await t.s.send("one"); await settle(); t.f.procs[0]!.crash(); }
      await settle();
      const stopped_ = stopped ? t.s.stop() : undefined;
      await settle(); gate.go(); await stopped_; await started; await settle();
      const v = t.view();
      return { state: v.state, locked: v.locked, notices: v.events.filter((e) => e.startsWith("notice")) };
    },
  ] as const)))),
  "N 一時チャットの起動の失敗の間に閉じる": async () => {
    const gate = deferred();
    const t = temp({ init: () => "error", stopGate: () => gate.p });
    const opening = t.chats.open("p"); await settle();
    const notices = t.hub.page("p#temp", { latest: true }, 50).events.map(line);
    const closing = t.chats.close("p"); await settle(); gate.go(); await closing;
    return { r: await opening, notices, left: t.f.procs.filter((p) => p.alive()).length, open: t.chats.get("p") !== undefined };
  },
  "N 一時チャットが途中で落ちる": async () => {
    const t = temp({ onUser: working });
    const r = await t.chats.open("p"); t.watch(); const c = t.chats.conversationOf("p#temp")!;
    await c.supervisor.send("one"); await settle(); t.f.procs[0]!.crash(); await settle();
    return { ok: r.ok, state: c.supervisor.state, procs: t.f.procs.length, events: t.events };
  },
  "N 一時チャットの起動の失敗の文": async () => ({ exit: await temp({ init: () => "exit" }).chats.open("p"), error: await temp({ init: () => "error" }).chats.open("p") }),
  // ---- 長い上限（mock の timer） ----
  "T1 Claude の initialize の答えが来ない": () => withMockTimers(async () => {
    const t = claude({ init: () => "mute", stopGate: () => new Promise<void>((r) => setTimeout(r, 3000)) });
    const r = await elapse(t.s.start());
    const at = { left: t.f.procs.filter((p) => p.alive()).length, locked: t.guard.readLock("s") !== null };
    return { ok: r.value.ok, reason: (r.value as { reason?: string }).reason, sec: r.sec, atReturn: at, notices: t.view().events };
  }),
  "T2 Codex の initialize 2 秒 + thread/resume 29 秒": () => withMockTimers(async () => {
    const t = codex({ initMs: 2000, resumeMs: 29_000 }, { resumeSessionId: "th-1" });
    const r = await elapse(t.s.start());
    return { ok: r.value.ok, sec: r.sec, state: t.s.state, events: t.view().events };
  }),
  "T3 一時チャットの initialize の答えが来ない": () => withMockTimers(async () => {
    const t = temp({ init: () => "mute" });
    const r = await elapse(t.chats.open("p"));
    return { r: r.value, sec: r.sec };
  }),
  // ---- 子の thread（subagent）の turn（Codex。子の知らせは親と同じ口に来る） ----
  ...Object.fromEntries((["始まった", "終わった", "失敗で終わった", "動く間に落ちた"] as const).flatMap((when) => (["中断", "追加の発言", "モデルの変更"] as const).map((what) => [
    `S Codex 親の作業中に子の turn が${when}後の${what}`,
    async () => {
      const t = codex();
      await t.s.start(); await t.s.send("zero"); await settle();
      const p = t.f.procs[0];
      p.child("tu-c", "inProgress"); p.childSay("c1", "子の文"); await settle();
      if (when === "終わった") p.child("tu-c", "completed");
      else if (when === "失敗で終わった") p.child("tu-c", "failed");
      else if (when === "動く間に落ちた") p.crash();
      await settle();
      const before = t.s.state;
      const o = what === "追加の発言" ? { sent: await t.s.send("more") } : op(what === "中断" ? t.s.interrupt() : t.s.setModel("other"));
      await settle();
      const last = t.f.procs.at(-1);
      if (last.turnId) { last.complete("completed"); await settle(); } // 親の turn を終える
      return { before, ...o, requests: t.f.procs.map((x: any) => x.calls.slice(1)), ...t.view() };
    },
  ] as const))),
  ...Object.fromEntries((["発言", "中断"] as const).map((what) => [
    `S Codex 親が待機中に子の turn が始まった後の${what}`,
    async () => {
      const t = codex();
      await t.s.start(); await t.s.send("zero"); await settle();
      const p = t.f.procs[0];
      p.complete("completed"); await settle(); p.child("tu-c", "inProgress"); await settle();
      const before = t.s.state;
      const o = what === "発言" ? { sent: await t.s.send("next") } : op(t.s.interrupt());
      await settle();
      return { before, ...o, requests: p.calls.slice(1), ...t.view() };
    },
  ] as const)),
  // ---- 次の発言が前の返事を待つ間に落ちる（Codex。時刻つき） ----
  ...Object.fromEntries((["起こし直す", "起こし直しに失敗する"] as const).map((how) => [`Q 次の発言が返事を待つ間に落ち、${how}`, () => timed({ steerReply: (x) => (x === "m1" ? { never: true } : {}), init: (n) => (n === 2 && how === "起こし直しに失敗する" ? "error" : "ok") }, async ({ t, p, wait, send }) => {
    send("m1"); await settle(); p.complete("completed"); await settle();
    send("next"); send("next2"); await wait(500); p.crash(); await settle(); await wait(3000);
    const q = t.f.procs.at(-1);
    if (q !== p && q.turnId) { q.complete("completed"); await settle(); }
  })])),
  "Q turn/start の答えを待つ間に落ちる": () => timed({ startReplyMs: 3000 }, async ({ p, wait, send }) => {
    send("first"); await settle(); send("more"); await wait(500); p.crash(); await settle(); await wait(3500);
  }, true),
};

/** 全部の台本を順に流す（1 つずつ。mock の timer を使う物が在るので並べない） */
export async function capture(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(scenarios)) out[name] = JSON.parse(JSON.stringify(await f())) as unknown;
  cleanup();
  return out;
}
