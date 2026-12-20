/**
 * 共通の会話の supervisor（Issue #8 の S2）。外から見える形は ConversationSupervisor と同じで、中は契約の AgentHandle だけを見る。
 *   状態: plugin の `status` event に従う（starting / idle / running / waiting_ask / stopped / error）。自分では推測しない。
 *   起こし直し: plugin の中。Center は `divider{restart, attempt}` で知り、途切れた turn に interrupted を足し、onRestart を呼ぶ。
 *   会話の id: `provider_session` event（hub には流さない）。guard の attach・onSessionId に使う。
 *   Center に残す物: guard・入力の lock・最初の発言の結末・sent-log・user_message の event・hub・budget・ask-broker・preflight。
 *   許可の問い: ToolApproval（契約）と ask-broker の橋（`approvalBridge`）。remember・updatedInput・answers を落とさない。
 *   会話の本文は log に出さない。
 */
import { isDeepStrictEqual } from "node:util";
import {
  AgentRuntimeError,
  type AgentHandle,
  type AgentInstance,
  type ApprovalDecision,
  type HandleCapabilities,
  type RunRequest,
  type RuntimeEvent,
  type ToolApproval,
} from "@agent-hand/bantou-agent-runtime";
import { ASK_ANSWER_LISTS, type AskBroker } from "./ask-broker.js";
import type { UserAttachment } from "./attachment-input.js";
import type { BufferBudget } from "./buffer-budget.js";
import type { ControlResult } from "./control-channel.js";
import type { ConversationHub } from "./conversation-hub.js";
import type { SupervisorStartResult, SupervisorState } from "./conversation-supervisor.js";
import { closeOpenTurn } from "./interrupted-turn.js";
import type { NormalizedOutput } from "./normalize.js";
import type { GuardClaim, ProcessGuard } from "./process-guard.js";
import { appendSent } from "./sent-log.js";
import type { ClientRef, ConversationEventBody } from "./types.js";
import { basename } from "node:path";

export type AgentConversationOptions = {
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  /** plugin の instance を作る。approval は Center の ask-broker に繋いだ物（契約の deps.approval に入れる） */
  agent: (approval: ToolApproval) => AgentInstance;
  /** start に渡す物（input は firstMessage が在ればそれ、無ければ空の文。interactive の plugin は空の初回入力を「発言なし」と扱う） */
  request: Omit<RunRequest, "input" | "mode" | "hooks">;
  sentLog?: string;
  firstMessage?: { text: string; from?: ClientRef };
  /** firstMessage の結末（1 回だけ）。true = 最初の turn が始まった（running を見た）、false = 始まる前に止まった・落ちた */
  onFirstMessage?: (sent: boolean) => void;
  askBroker?: AskBroker;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onStateChange?: (state: SupervisorState, prev: SupervisorState) => void;
  onSessionId?: (id: string, prev: string | null) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  now?: () => number;
  log?: (msg: string) => void;
};

export interface AgentConversation {
  start(): Promise<SupervisorStartResult>;
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): boolean;
  interrupt(): Promise<ControlResult>;
  setModel(model: string): Promise<ControlResult>;
  setPermissionMode(mode: string): Promise<ControlResult>;
  stop(): Promise<void>;
  readonly state: SupervisorState;
  readonly sessionId: string | null;
  readonly capabilities: HandleCapabilities | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  readonly inputLocked: boolean;
}

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** ask-broker（control の形）と契約の ToolApproval の橋。broker が無い・取り消しは deny。 */
export function approvalBridge(broker: AskBroker | undefined): ToolApproval {
  let seq = 0;
  return async (req): Promise<ApprovalDecision> => {
    if (!broker) return { decision: "deny", reason: "no ask broker" };
    const suggestions = req.suggestions === undefined ? undefined : Array.isArray(req.suggestions) ? req.suggestions : [req.suggestions];
    let r: { ok: boolean; response?: unknown };
    try {
      r = await broker.onCanUseTool({
        requestId: `${req.askId}#${++seq}`,
        subtype: "can_use_tool",
        request: { subtype: "can_use_tool", tool_name: req.toolName, input: req.input, ...(suggestions ? { permission_suggestions: suggestions } : {}) },
        signal: req.signal,
      });
    } catch {
      return { decision: "deny", reason: "cancelled" };
    }
    if (!r.ok || !isRec(r.response)) return { decision: "deny", reason: "cancelled" };
    const resp = r.response;
    if (resp.behavior === "deny") return { decision: "deny", ...(typeof resp.message === "string" ? { reason: resp.message } : {}) };
    if (resp.behavior !== "allow") return { decision: "deny", reason: "cancelled" };
    const lists = (resp as { [ASK_ANSWER_LISTS]?: unknown })[ASK_ANSWER_LISTS];
    if (isRec(lists)) {
      const answers: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(lists)) answers[k] = Array.isArray(v) ? v.map(String) : [String(v)];
      return { decision: "answer", answers };
    }
    // broker は通常の承認でも元の input を updatedInput に入れる。同値なら省略し、実際の書き換えだけを渡す
    const changed = isRec(resp.updatedInput) && !isDeepStrictEqual(resp.updatedInput, req.input);
    return {
      decision: "allow",
      ...(resp.updatedPermissions !== undefined ? { remember: true } : {}),
      ...(changed ? { updatedInput: resp.updatedInput as Record<string, unknown> } : {}),
    };
  };
}

const STATE_OF: Record<string, SupervisorState> = { starting: "starting", idle: "ready", running: "busy", waiting_ask: "busy", stopped: "stopped", error: "failed" };

export function createAgentConversation(o: AgentConversationOptions): AgentConversation {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  let state: SupervisorState = "starting";
  let started = false;
  let stopping = false;
  let sessionId: string | null = o.request.resumeRef ?? null;
  let claim: GuardClaim | null = null;
  let handle: AgentHandle | null = null;
  let pid: number | undefined;
  let restarts = 0;
  let inputLocked = true;
  let firstSettled = false;
  const gateAbort = new AbortController();
  const runAbort = new AbortController();
  let readyWaiter: ((r: SupervisorStartResult) => void) | null = null;
  o.askBroker?.bindSessionId(() => sessionId ?? "");

  const settleFirst = (sent: boolean) => {
    inputLocked = false;
    if (firstSettled || !o.firstMessage) return;
    firstSettled = true;
    try { o.onFirstMessage?.(sent); } catch (e) { log(`agent-conversation: 最初の発言の受け手で例外 (${o.session}) ${e instanceof Error ? e.message : String(e)}`); }
  };
  const setState = (next: SupervisorState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    if (next === "busy") settleFirst(true);
    if (next === "ready" && !o.firstMessage) inputLocked = false;
    if (next === "stopped" || next === "failed") settleFirst(false);
    o.onStateChange?.(next, prev);
  };
  const stamp = (body: ConversationEventBody) => o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId ?? "" } } as NormalizedOutput);
  const rememberSessionId = (id: string) => {
    if (!id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    claim?.attach(pid ?? 0, id);
    o.onSessionId?.(id, prev);
  };
  const finishRun = (next: "stopped" | "failed") => {
    o.askBroker?.cancelAll();
    claim?.release();
    claim = null;
    o.budget.setState(o.session, "stopped");
    setState(next);
  };

  const onEvent = (e: RuntimeEvent) => {
    switch (e.kind) {
      case "provider_session":
        rememberSessionId(e.id);
        return;
      case "run_end": {
        if (state === "stopped" || state === "failed") return;
        const err = e.result.error;
        if (stopping || e.result.outcome !== "error") {
          finishRun("stopped");
          readyWaiter?.({ ok: false, reason: "state" });
        } else {
          stamp({ kind: "notice", level: "error", code: err?.code ?? "process_exited", text: "agent の process が止まりました" });
          finishRun("failed");
          readyWaiter?.({ ok: false, reason: "initialize", message: err?.message });
        }
        readyWaiter = null;
        return;
      }
      case "divider":
        if (e.reason === "restart") {
          restarts = e.attempt ?? restarts + 1;
          closeOpenTurn(o.hub, o.session, { sessionId: sessionId ?? "", now });
          stamp(e);
          o.onRestart?.({ attempt: restarts, sessionId });
          return;
        }
        stamp(e);
        return;
      case "status": {
        const next = STATE_OF[e.state];
        if (next && next !== "stopped" && next !== "failed") {
          setState(next);
          if ((next === "ready" || next === "busy") && readyWaiter) { const w = readyWaiter; readyWaiter = null; w({ ok: true }); }
        }
        stamp(e);
        return;
      }
      default:
        stamp(e);
    }
  };

  const pump = async (h: AgentHandle) => {
    try {
      for await (const e of h.events) onEvent(e);
    } catch (err) {
      log(`agent-conversation: events が例外 (${o.session}) ${err instanceof Error ? err.message : String(err)}`);
    }
    if (state !== "stopped" && state !== "failed") {
      stamp({ kind: "notice", level: "error", code: "process_exited", text: "agent の process が止まりました" });
      finishRun("failed");
      readyWaiter?.({ ok: false, reason: "initialize" });
      readyWaiter = null;
    }
  };

  const result = async (subtype: string, f: () => Promise<void>): Promise<ControlResult> => {
    if (!handle) return { ok: false, kind: "not_sent", subtype };
    try {
      await f();
      return { ok: true, response: {} };
    } catch (e) {
      if (e instanceof AgentRuntimeError && e.code === "unsupported_operation") return { ok: false, kind: "unsupported", subtype, message: e.message } as ControlResult;
      return { ok: false, kind: "error", subtype, message: e instanceof Error ? e.message : String(e) } as ControlResult;
    }
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    const h = handle;
    if (!h || (state !== "ready" && state !== "busy")) return false;
    appendSent(o.sentLog, { at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from, ...(sessionId ? { sid: sessionId } : {}) });
    stamp({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: state === "busy" });
    void h.send({ text, ...(attachments.length ? { attachments: attachments.map((a) => ({ ref: { ...a.ref }, path: a.path, image: !!a.image })) } : {}) }).catch((err) => {
      stamp({ kind: "notice", level: "error", code: "send_failed", text: err instanceof Error ? err.message : String(err) });
    });
    return true;
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const c = o.guard.claim(o.session);
      if (!c.ok) {
        setState("stopped");
        settleFirst(false);
        return { ok: false, reason: c.reason };
      }
      claim = c;
      o.budget.setState(o.session, "running");
      if (o.preflight) {
        const g = await o.preflight(gateAbort.signal);
        if (stopping) { settleFirst(false); return { ok: false, reason: "state" }; }
        if (!g.ok) {
          log(`agent-conversation: 関門で止めた (${o.session}) ${g.reason}`);
          finishRun("stopped");
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      const first = o.firstMessage;
      if (first) stamp({ kind: "user_message", text: first.text, from: first.from ?? CENTER, queued: false });
      if (first) appendSent(o.sentLog, { at: Date.now(), text: first.text, files: [], from: first.from ?? CENTER, ...(sessionId ? { sid: sessionId } : {}) });
      const ready = new Promise<SupervisorStartResult>((r) => { readyWaiter = r; });
      try {
        const inst = o.agent(approvalBridge(o.askBroker));
        handle = inst.start(
          { ...o.request, mode: "interactive", input: { text: first?.text ?? "" }, hooks: { onSpawn: (p) => { pid = p.pid; claim?.attach(p.pid, sessionId); } } },
          runAbort.signal,
        );
      } catch (err) {
        stamp({ kind: "notice", level: "error", code: "spawn_failed", text: "agent の起動に失敗しました" });
        finishRun("failed");
        return { ok: false, reason: "spawn", message: err instanceof Error ? err.message : String(err) };
      }
      void pump(handle);
      const r = await ready;
      if (!r.ok && state === "failed") stamp({ kind: "notice", level: "error", code: "initialize_failed", text: "agent の起動に失敗しました" });
      return r;
    },
    send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    interrupt: () => result("interrupt", () => handle!.interrupt()),
    setModel: (model) => result("set_model", () => handle!.setModel(model)),
    setPermissionMode: (mode) => result("set_permission_mode", () => handle!.setPermissionMode(mode)),
    async stop() {
      if (stopping) return;
      stopping = true;
      gateAbort.abort();
      o.askBroker?.cancelAll();
      const h = handle;
      if (h) await h.close().catch(() => undefined);
      runAbort.abort();
      if (state !== "stopped" && state !== "failed") finishRun("stopped");
      readyWaiter?.({ ok: false, reason: "state" });
      readyWaiter = null;
    },
    get state() { return state; },
    get sessionId() { return sessionId; },
    get capabilities() { return handle?.capabilities ?? null; },
    get pid() { return pid; },
    get restarts() { return restarts; },
    get inputLocked() { return inputLocked; },
  };
}
