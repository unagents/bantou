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
  type SendReceipt,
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
  /** start に渡す物（interactive の start は発言を受けない。最初の発言は起動が済んでから send で送る） */
  request: Omit<RunRequest, "input" | "mode" | "hooks">;
  sentLog?: string;
  firstMessage?: { text: string; from?: ClientRef };
  /** firstMessage の結末（1 回だけ）。true = 最初の turn が始まった（running を見た）、false = 始まる前に止まった・落ちた */
  onFirstMessage?: (sent: boolean) => void;
  askBroker?: AskBroker;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** cause: "output" = 発言が無いのに相手が自分で始めた turn（agent-events.ts が turn の始まりの知らせに使う） */
  onStateChange?: (state: SupervisorState, prev: SupervisorState, cause?: "output") => void;
  onSessionId?: (id: string, prev: string | null) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  now?: () => number;
  log?: (msg: string) => void;
  /** 起動（最初の status: idle まで）を待つ上限。既定は今の initialize の上限と同じ 30 秒 */
  startTimeoutMs?: number;
  /** stop で plugin の close を待つ上限。既定 5 秒 */
  closeTimeoutMs?: number;
};

export interface AgentConversation {
  start(): Promise<SupervisorStartResult>;
  /** 送った直後に busy にして user_message を出す。plugin が受け取った（accepted）時だけ true */
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): Promise<boolean>;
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
  return async (req): Promise<ApprovalDecision> => {
    if (!broker) return { decision: "deny", reason: "no ask broker" };
    const suggestions = req.suggestions === undefined ? undefined : Array.isArray(req.suggestions) ? req.suggestions : [req.suggestions];
    let r: { ok: boolean; response?: unknown };
    try {
      r = await broker.onCanUseTool({
        requestId: req.askId,
        subtype: "can_use_tool",
        request: { subtype: "can_use_tool", tool_name: req.toolName, input: req.input, ...(req.description ? { description: req.description } : {}), ...(suggestions ? { permission_suggestions: suggestions } : {}) },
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
const DEFAULT_START_TIMEOUT_MS = 30_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000;

export function createAgentConversation(o: AgentConversationOptions): AgentConversation {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  let state: SupervisorState = "starting";
  let started = false;
  let stopping = false;
  let stopPromise: Promise<void> | null = null;
  let sessionId: string | null = o.request.resumeRef ?? null;
  let claim: GuardClaim | null = null;
  let handle: AgentHandle | null = null;
  let pid: number | undefined;
  let restarts = 0;
  let inputLocked = true;
  let firstSettled = false;
  let statusSeq = 0;
  const gateAbort = new AbortController();
  const runAbort = new AbortController();
  let readyWaiter: ((r: SupervisorStartResult) => void) | null = null;
  o.askBroker?.bindSessionId(() => sessionId ?? "");

  /** callback の例外で会話を落とさない（log に残す） */
  const safe = (what: string, f: () => void) => {
    try { f(); } catch (e) { log(`agent-conversation: ${what} で例外 (${o.session}) ${e instanceof Error ? e.message : String(e)}`); }
  };
  const settleFirst = (sent: boolean) => {
    inputLocked = false;
    if (firstSettled || !o.firstMessage) return;
    firstSettled = true;
    safe("onFirstMessage", () => o.onFirstMessage?.(sent));
  };
  const setState = (next: SupervisorState, cause?: "output") => {
    if (next === state) return;
    const prev = state;
    state = next;
    if (next === "ready" && !o.firstMessage) inputLocked = false;
    if (next === "stopped" || next === "failed") settleFirst(false);
    safe("onStateChange", () => o.onStateChange?.(next, prev, cause));
  };
  const stamp = (body: ConversationEventBody) => o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId ?? "" } } as NormalizedOutput);
  const attachNow = () => { if (pid) claim?.attach(pid, sessionId); };
  const rememberSessionId = (id: string) => {
    if (!id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    attachNow(); // pid が分かるまで attach しない（pid 0 を書かない）
    safe("onSessionId", () => o.onSessionId?.(id, prev));
  };
  const finishRun = (next: "stopped" | "failed") => {
    o.askBroker?.cancelAll();
    claim?.release();
    claim = null;
    o.budget.setState(o.session, "stopped");
    setState(next);
  };
  const resolveReady = (r: SupervisorStartResult) => { const w = readyWaiter; readyWaiter = null; w?.(r); };
  const interruptOpenTurn = () => closeOpenTurn(o.hub, o.session, { sessionId: sessionId ?? "", now });

  const onEvent = (e: RuntimeEvent) => {
    switch (e.kind) {
      case "provider_session":
        rememberSessionId(e.id);
        return;
      case "run_end": {
        if (state === "stopped" || state === "failed") return;
        const err = e.result.error;
        if (stopping) {
          finishRun("stopped");
          resolveReady({ ok: false, reason: "state" });
          return;
        }
        // 止めていないのに終わった: 開いた turn に interrupted を 1 回足し、notice を出し、今と同じ状態（failed か stopped）にする
        const starting = readyWaiter !== null;
        const failed = e.result.outcome === "error";
        interruptOpenTurn();
        // 起動の途中なら、失敗の notice は start が 1 件だけ出す
        if (!starting) stamp(failed
          ? { kind: "notice", level: "error", code: err?.code ?? "process_exited", text: "agent の process が止まりました" }
          : { kind: "notice", level: "warn", code: "process_exited", text: "agent が終了しました" });
        finishRun(failed ? "failed" : "stopped");
        resolveReady(failed ? { ok: false, reason: "initialize", message: err?.message } : { ok: false, reason: "state" });
        return;
      }
      case "divider":
        if (e.reason === "restart") {
          restarts = e.attempt ?? restarts + 1;
          interruptOpenTurn();
          stamp(e);
          setState("starting"); // 起こし直しは starting → ready と必ず通る
          safe("onRestart", () => o.onRestart?.({ attempt: restarts, sessionId }));
          return;
        }
        stamp(e);
        return;
      case "status": {
        statusSeq++;
        const next = STATE_OF[e.state];
        if (next && next !== "stopped" && next !== "failed") {
          setState(next, e.cause);
          if ((next === "ready" || next === "busy") && readyWaiter) resolveReady({ ok: true });
        }
        // hub へは今の 3 者の normalizer と同じ物だけ流す（running と、permissionMode を運ぶ物）。待機・起動の知らせは流さない
        if (e.state === "running" || e.permissionMode !== undefined) {
          const { cause: _cause, ...body } = e;
          stamp(body);
        }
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
      const starting = readyWaiter !== null;
      interruptOpenTurn();
      if (!starting) stamp({ kind: "notice", level: "error", code: "process_exited", text: "agent の process が止まりました" });
      finishRun("failed");
      resolveReady({ ok: false, reason: "initialize" });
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

  const sendFailed = (text: string) => stamp({ kind: "notice", level: "error", code: "send_failed", text });

  /** 発言を送る。user_message は送る直前に出し、state は送った直後に busy にする。sent-log は plugin が受け取った後に ref つきで残す。 */
  const deliver = async (text: string, from: ClientRef, attachments: readonly UserAttachment[]): Promise<boolean> => {
    const h = handle;
    if (!h) return false;
    const wasBusy = state === "busy";
    stamp({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: wasBusy });
    const seqAtSend = statusSeq;
    if (state === "ready") setState("busy");
    const revert = () => { if (!wasBusy && state === "busy" && statusSeq === seqAtSend) setState("ready"); };
    let r: SendReceipt;
    try {
      r = await h.send({ text, ...(attachments.length ? { attachments: attachments.map((a) => ({ ref: { ...a.ref }, path: a.path, image: !!a.image })) } : {}) });
    } catch (err) {
      sendFailed(err instanceof Error ? err.message : String(err));
      revert();
      return false;
    }
    if (!r.accepted) {
      sendFailed(r.reason);
      revert();
      return false;
    }
    appendSent(o.sentLog, {
      at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from,
      ...(r.ref?.uuid ? { uuid: r.ref.uuid } : {}), ...(r.ref?.thread ? { thread: r.ref.thread } : {}), ...(sessionId ? { sid: sessionId } : {}),
    });
    return true;
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): Promise<boolean> => {
    if (!handle || (state !== "ready" && state !== "busy")) return Promise.resolve(false);
    return deliver(text, from, attachments);
  };

  const stopNow = async () => {
    gateAbort.abort();
    o.askBroker?.cancelAll();
    const h = handle;
    if (h) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((r) => { timer = setTimeout(r, o.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS); });
      try { await Promise.race([h.close().catch(() => undefined), limit]); } finally { clearTimeout(timer); }
    }
    runAbort.abort();
    // close が返らなくても、lock・budget・待っている問いを片付けて返る
    if (state !== "stopped" && state !== "failed") finishRun("stopped");
    o.askBroker?.cancelAll();
    resolveReady({ ok: false, reason: "state" });
  };

  return {
    async start() {
      if (started || stopping) return { ok: false, reason: "state" };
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
      const ready = new Promise<SupervisorStartResult>((r) => { readyWaiter = r; });
      try {
        const inst = o.agent(approvalBridge(o.askBroker));
        handle = inst.start(
          { ...o.request, mode: "interactive", input: { text: "" }, hooks: { onSpawn: (p) => { if (p && p.pid > 0) { pid = p.pid; attachNow(); } } } },
          runAbort.signal,
        );
      } catch (err) {
        stamp({ kind: "notice", level: "error", code: "spawn_failed", text: "agent の起動に失敗しました" });
        finishRun("failed");
        return { ok: false, reason: "spawn", message: err instanceof Error ? err.message : String(err) };
      }
      const h = handle;
      void pump(h);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<SupervisorStartResult>((r) => { timer = setTimeout(() => r({ ok: false, reason: "initialize", message: "start timed out" }), o.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS); });
      const r = await Promise.race([ready, timeout]);
      clearTimeout(timer);
      if (!r.ok && state !== "stopped" && !stopping) {
        // 起動の失敗の notice は 1 件
        stamp({ kind: "notice", level: "error", code: "initialize_failed", text: "agent の起動に失敗しました" });
        if (state !== "failed") { readyWaiter = null; void h.close().catch(() => undefined); finishRun("failed"); }
      }
      if (!r.ok) { settleFirst(false); return r; }
      const first = o.firstMessage;
      if (first) {
        const sent = await deliver(first.text, first.from ?? CENTER, []);
        settleFirst(sent);
      }
      return r;
    },
    send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    interrupt: () => result("interrupt", () => handle!.interrupt()),
    setModel: (model) => result("set_model", () => handle!.setModel(model)),
    setPermissionMode: (mode) => result("set_permission_mode", () => handle!.setPermissionMode(mode)),
    stop() {
      stopping = true;
      return (stopPromise ??= stopNow());
    },
    get state() { return state; },
    get sessionId() { return sessionId; },
    get capabilities() { return handle?.capabilities ?? null; },
    get pid() { return pid; },
    get restarts() { return restarts; },
    get inputLocked() { return inputLocked; },
  };
}
