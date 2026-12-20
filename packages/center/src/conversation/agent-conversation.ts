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
  CONVERSATION_CLOSE_GRACE_MS,
  type AgentHandle,
  type AgentInstance,
  type ApprovalDecision,
  type RunRequest,
  type SendReceipt,
  type RuntimeEvent,
  type ToolApproval,
} from "@agent-hand/bantou-agent-bridge/runtime";
import { ASK_ANSWER_LISTS, type AskBroker } from "./ask-broker.js";
import type { UserAttachment } from "./attachment-input.js";
import type { BufferBudget } from "./buffer-budget.js";
import type { ConversationHub } from "./conversation-hub.js";
import type { ControlResult, ConversationSupervisor, SendOutcome, SupervisorStartResult, SupervisorState } from "./conversation-supervisor.js";
import { closeOpenTurn, RESTART_INTERRUPT_TEXT, STOP_INTERRUPT_TEXT } from "./interrupted-turn.js";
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
  /**
   * 起動（最初の status: idle まで）を待つ上限。plugin が何も知らせない時の最後の保険で、既定 120 秒。
   * 上限は plugin が段ごとに持つ（Claude の準備 30 秒、Codex の initialize 30 秒と thread/start・resume 30 秒）。ここを短くすると、後の段の持ち分が減る
   */
  startTimeoutMs?: number;
  /** stop で、終端を読み切るのを待つ上限。既定は包みの上限（9 秒。ここで必ず終端が来る）+ 1 秒 */
  closeTimeoutMs?: number;
  /** 最初の発言の started を待つ上限（plugin が上限を持つので、取りこぼしへの保険）。既定 60 秒 */
  firstStartedCapMs?: number;
};

/** 外から見える形は ConversationSupervisor と同じ（別の型を持たない） */
export type AgentConversation = ConversationSupervisor;

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** ask-broker（control の形）と契約の ToolApproval の橋。broker が無い・取り消しは deny。 */
export function approvalBridge(broker: AskBroker | undefined, reasonOf?: () => string | undefined): ToolApproval {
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
      }, reasonOf?.() !== undefined ? { reason: reasonOf()! } : undefined);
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

/** plugin が、run の失敗の理由を自分で知らせる notice の code。出ていれば、同じ失敗を重ねて知らせない（1 つの失敗に 1 件） */
const FAILURE_NOTICES: ReadonlySet<string> = new Set(["spawn_failed", "initialize_failed", "process_exited", "restart_failed"]);
const STATE_OF: Record<string, SupervisorState> = { starting: "starting", idle: "ready", running: "busy", waiting_ask: "busy", stopped: "stopped", error: "failed" };
const DEFAULT_START_TIMEOUT_MS = 120_000;
const DEFAULT_CLOSE_TIMEOUT_MS = CONVERSATION_CLOSE_GRACE_MS + 1_000;

export function createAgentConversation(o: AgentConversationOptions): AgentConversation {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  let state: SupervisorState = "starting";
  let started = false;
  let stopping = false;
  /** 止めるのは、続きから起こし直す為（モデルの変更など）。途切れた turn の印を「再起動で中断した」にする */
  let restarting = false;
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
  const isDead = (): boolean => state === "stopped" || state === "failed";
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
    if (next === "stopped" || next === "failed") ended();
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
  let failureTold = false;
  /** 失敗の知らせ。plugin が既に理由を知らせていれば足さない */
  const tellFailure = (code: string, text: string, level: "error" | "warn" = "error") => {
    if (failureTold) return;
    failureTold = true;
    stamp({ kind: "notice", level, code, text });
  };
  const because = (text: string, why: string | undefined) => (why ? `${text}（${why}）` : text);
  const resolveReady = (r: SupervisorStartResult) => { const w = readyWaiter; readyWaiter = null; w?.(r); };
  /**
   * この run で始まり、終わりの知らせの来ていない道具と task。閉じるのは plugin の責任だが、close が上限で切れた・plugin が落ちた時に
   * 枠が「実行中」のまま残らない様に、run の終わりに残った物だけをここで閉じる。
   */
  const openCalls = new Map<string, string | undefined>();
  const openTasks = new Map<string, Extract<ConversationEventBody, { kind: "task" }>>();
  const track = (e: ConversationEventBody) => {
    if (e.kind === "turn_end") { for (const [id, parent] of openCalls) if (!parent) openCalls.delete(id); } // 本体の道具は turn と一緒に終わる
    else if (e.kind === "tool_call") openCalls.set(e.toolUseId, e.parentToolUseId);
    else if (e.kind === "tool_result") openCalls.delete(e.toolUseId);
    else if (e.kind === "task" && e.taskId !== "") {
      if (e.phase === "notification") openTasks.delete(e.taskId);
      else openTasks.set(e.taskId, { ...openTasks.get(e.taskId), ...e });
    }
  };
  const closeLeftovers = (text: string) => {
    for (const [id, parent] of openCalls) stamp({ kind: "tool_result", toolUseId: id, content: text, isError: true, outcome: "interrupted", ...(parent ? { parentToolUseId: parent } : {}) });
    for (const [id, t] of openTasks) stamp({ kind: "task", taskId: id, phase: "notification", ...(t.toolUseId ? { toolUseId: t.toolUseId } : {}), ...(t.taskType ? { taskType: t.taskType } : {}), ...(t.ownedBySubagent ? { ownedBySubagent: true as const } : {}), taskStatus: "stopped" });
    openCalls.clear();
    openTasks.clear();
  };
  const interruptOpenTurn = (stopped = false) => {
    closeLeftovers(stopped ? STOP_INTERRUPT_TEXT : RESTART_INTERRUPT_TEXT);
    closeOpenTurn(o.hub, o.session, { sessionId: sessionId ?? "", now, ...(stopped ? { stopped } : {}) });
  };
  /** 止めた為の終わり。turn の途中（busy）だった時だけ中断の印を付ける（待機中に動いていた subagent だけの時は、本体の turn を中断にしない） */
  const finishStopped = () => {
    if (state === "busy") interruptOpenTurn(!restarting);
    else closeLeftovers(restarting ? RESTART_INTERRUPT_TEXT : STOP_INTERRUPT_TEXT);
    finishRun("stopped");
  };

  /** 起動を諦めた（上限を過ぎた）。子が終わるのを待っている間に来る物は、会話に足さない */
  let gaveUp = false;
  const onEvent = (e: RuntimeEvent) => {
    if (isDead() || gaveUp) return; // 止まった・落ちたと決めた後に遅れて来た物は、会話に足さない
    switch (e.kind) {
      case "provider_session":
        rememberSessionId(e.id);
        return;
      case "ask_order":
      case "send_wait":
        return; // 包みが取る印。問いそのものは ask-broker が hub に入れる
      case "run_end": {
        const err = e.result.error;
        if (stopping) {
          // 止められる前に失敗が決まっていた（decidedBeforeStop）: 失敗の理由を画面の event に 1 回だけ残す。利用者が止めた普通の時（印なし）は変えない
          if (e.decidedBeforeStop === true && e.result.outcome === "error") tellFailure(err?.code ?? "process_exited", err?.message || "agent の process が止まりました");
          finishStopped();
          resolveReady({ ok: false, reason: "state" });
          return;
        }
        // 止めていないのに終わった: 開いた turn に interrupted を 1 回足し、notice を出し、今と同じ状態（failed か stopped）にする
        const starting = readyWaiter !== null;
        const failed = e.result.outcome === "error";
        interruptOpenTurn();
        // 起動の途中なら、失敗の notice は start が 1 件だけ出す
        if (!starting && failed) tellFailure(err?.code ?? "process_exited", because("agent の process が止まりました", err?.message));
        else if (!starting) tellFailure("process_exited", "agent が終了しました", "warn");
        finishRun(failed ? "failed" : "stopped");
        resolveReady(failed ? { ok: false, reason: err?.code === "executable_missing" || err?.code === "permission_denied" ? "spawn" : "initialize", message: err?.message, ...(err ? { code: err.code } : {}) } : { ok: false, reason: "state" });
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
        // 起動・起こし直しの最中（starting）に来る running は、stream の init の表示用の記録（Claude の normalizer）。状態は ready の status で動かす
        const recordOnly = e.record === true || (state === "starting" && (e.state === "running" || e.state === "waiting_ask"));
        // 止めている間の status は状態を動かさない（終わりの event が流れて来る間に ready へ戻り、待っていた発言が送られない様に）
        if (next && next !== "stopped" && next !== "failed" && !recordOnly && !stopping) {
          setState(next, e.cause);
          if ((next === "ready" || next === "busy") && readyWaiter) resolveReady({ ok: true });
        }
        // hub へは今の 3 者の normalizer と同じ物だけ流す（running と、permissionMode を運ぶ物）。待機・起動の知らせは流さない
        if (!e.stateOnly && (e.state === "running" || e.permissionMode !== undefined)) {
          const { cause: _cause, record: _record, stateOnly: _stateOnly, ...body } = e;
          stamp(body);
        }
        return;
      }
      default:
        if (e.kind === "notice" && e.level === "error" && FAILURE_NOTICES.has(e.code)) failureTold = true;
        track(e);
        stamp(restarting && e.kind === "tool_result" && e.outcome === "interrupted" ? { ...e, content: RESTART_INTERRUPT_TEXT } : e);
    }
  };

  /** events を読み切った印（stop が、close の中で出た終わりの event を取りこぼさない為） */
  let pumped: Promise<void> = Promise.resolve();
  const pump = async (h: AgentHandle) => {
    try {
      for await (const e of h.events) onEvent(e);
    } catch (err) {
      log(`agent-conversation: events が例外 (${o.session}) ${err instanceof Error ? err.message : String(err)}`);
    }
    if (stopping && !isDead()) finishStopped();
    if (!isDead() && !gaveUp) {
      const starting = readyWaiter !== null;
      interruptOpenTurn();
      if (!starting) tellFailure("process_exited", "agent の process が止まりました");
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
      if (e instanceof AgentRuntimeError) {
        // 契約の error の code を、切り替え前の ControlResult と同じ返り値に写す（docs/design/agent-plugins.md「Center のつなぎ」の表）
        if (e.code === "unsupported_operation") return { ok: false, kind: "unsupported", subtype, message: e.message } as ControlResult;
        // 止める turn が無い interrupt は今まで ok（起動の途中で、指示を渡せていない時は not_sent）。setModel / setPermissionMode は「送れなかった」（記録は保存済みで次の起動から効く）
        if (e.code === "not_running") return subtype === "interrupt" && !e.undelivered ? { ok: true, response: {} } : { ok: false, kind: "not_sent", subtype, message: e.message } as ControlResult;
        // 発言を送った後で turn がまだ始まっていない interrupt は、今まで not_sent（届いていない。resolver は false）
        if (e.code === "turn_starting") return { ok: false, kind: "not_sent", subtype, message: e.message } as ControlResult;
        // 終わった・終わりかけの子: 今の exited
        if (e.code === "run_closed") return { ok: false, kind: "exited", subtype, message: e.message } as ControlResult;
      }
      return { ok: false, kind: "error", subtype, message: e instanceof Error ? e.message : String(e) } as ControlResult;
    }
  };

  const sendFailed = (text: string) => stamp({ kind: "notice", level: "error", code: "send_failed", text });

  /** stop・crash・上限の待ちを切る為の、終わった知らせ（finishRun で解く） */
  let ended!: () => void;
  const endedP = new Promise<void>((r) => { ended = r; });
  const FIRST_STARTED_CAP_MS = 60_000; // 契約の started は plugin が上限を持つ。ここは取りこぼしへの最後の保険
  let sendChain: Promise<unknown> = Promise.resolve();

  type Sending = { receipt: Promise<SendReceipt>; queued: boolean; seqAtSend: number };
  /**
   * 渡した発言の受け取りを、渡した順に記録する。user_message と sent-log は plugin が受け取った（accepted）後に出す（断られたら残さない）。
   * 返すのは「渡せたか」（渡せなければ outcome に種類）。started は first の時だけ待つ。
   */
  const recordOne = async (sending: Sending | null, text: string, from: ClientRef, attachments: readonly UserAttachment[], first: boolean): Promise<{ ok: boolean; outcome: SendOutcome; started?: Promise<{ ok: boolean }> }> => {
    const notRunning = { ok: false, outcome: "not_running" as const };
    if (!sending) return notRunning;
    const { receipt, queued, seqAtSend } = sending;
    let r: SendReceipt | "ended";
    try {
      r = await Promise.race([receipt, endedP.then(() => "ended" as const)]);
    } catch (err) {
      if (stopping || isDead()) return notRunning;
      sendFailed(err instanceof Error ? err.message : String(err));
      return { ok: false, outcome: "refused" };
    }
    // stop の後に遅れて来た返事は、何も変えない
    if (r === "ended" || stopping || isDead()) return notRunning;
    if (!r.accepted) {
      sendFailed(r.reason);
      return { ok: false, outcome: r.interrupted ? "interrupted" : "refused" };
    }
    stamp({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued });
    appendSent(o.sentLog, {
      at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from,
      ...(r.ref?.uuid ? { uuid: r.ref.uuid } : {}), ...(r.ref?.thread ? { thread: r.ref.thread } : sessionId ? { sid: sessionId } : {}), // thread の在る会話（Codex）は thread が会話の id
    });
    if (state === "ready" && statusSeq === seqAtSend) setState("busy");
    if (!first || !r.started) return { ok: true, outcome: "ok" };
    return { ok: true, outcome: "ok", started: r.started };
  };
  let delivering = 0;
  /**
   * 発言はすぐ plugin へ渡す（前の発言の返事をここで待たない）。発言と操作（中断・モデル・権限の mode）の順は、頼まれた順に受けた plugin が守る
   * （自分の側の仕事 = 添付の読み・書き込みの順だけを待ち、相手の返事は待たない）。ここで待つと、相手が答えない間、止める指示が届かない。
   */
  const deliver = (text: string, from: ClientRef, attachments: readonly UserAttachment[], first = false) => {
    const h = handle;
    let sending: Sending | null = null;
    if (h && !stopping && !isDead()) {
      const receipt = h.send({ text, ...(attachments.length ? { attachments: attachments.map((a) => ({ ref: { ...a.ref }, path: a.path, image: !!a.image })) } : {}) });
      receipt.catch(() => undefined); // 結末は recordOne が順に見る
      sending = { receipt, queued: state === "busy" || delivering > 0, seqAtSend: statusSeq };
    }
    delivering++;
    const run = sendChain.then(() => recordOne(sending, text, from, attachments, first));
    sendChain = run.then(() => undefined, () => undefined).then(() => { delivering--; });
    return run;
  };

  const sendUser = async (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): Promise<SendOutcome> => {
    if (!handle || (state !== "ready" && state !== "busy")) return "not_running";
    return (await deliver(text, from, attachments)).outcome;
  };

  const stopNow = async () => {
    gateAbort.abort();
    // 開いた問いは終端を待たず、すぐ取り消しとして届ける。続けて（同じ tick で）plugin を閉じ始めるので、その答えは止めている相手へ書かれない
    o.askBroker?.cancelAll();
    const closed = handle?.close().catch(() => undefined);
    if (closed) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((r) => { timer = setTimeout(r, o.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS); });
      // close の間に plugin が出す終わりの event（動いていた subagent・道具を閉じる物）と終端を読み切ってから「止まった」とする
      try { await Promise.race([closed.then(() => pumped), limit]); } finally { clearTimeout(timer); }
    }
    runAbort.abort();
    ended();
    // 終端が来なくても、開いた枠・lock・budget・待っている問いを片付けて返る
    if (!isDead()) finishStopped();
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
          { ...o.request, mode: "interactive", input: { text: "" }, hooks: { onSpawn: (p) => { if (p && p.pid > 0) { pid = p.pid; attachNow(); } }, onExit: () => { pid = undefined; } } },
          runAbort.signal,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        tellFailure("spawn_failed", because("agent の起動に失敗しました", message));
        finishRun("failed");
        return { ok: false, reason: "spawn", message };
      }
      const h = handle;
      pumped = pump(h);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<SupervisorStartResult>((r) => { timer = setTimeout(() => r({ ok: false, reason: "initialize", message: "start timed out", code: "timed_out" }), o.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS); });
      const r = await Promise.race([ready, timeout]);
      clearTimeout(timer);
      if (!r.ok && state !== "stopped" && !stopping) {
        // 起動の失敗の notice は 1 件
        tellFailure("initialize_failed", because("agent の起動に失敗しました", r.message));
        if (state !== "failed") {
          // 子が終わってから lock を外して返る。先に返ると、同じ会話の子が 2 つ動きうる
          readyWaiter = null;
          gaveUp = true;
          await h.close().catch(() => undefined);
          if (!isDead()) finishRun(stopping ? "stopped" : "failed");
        }
      }
      if (!r.ok) { settleFirst(false); return r; }
      const first = o.firstMessage;
      if (first) {
        // ready の直後に stop した時は送らない
        if (stopping) { settleFirst(false); return r; }
        // start は最初の発言の accepted で返す。started の待ちは外で続け、入力の lock と onFirstMessage の結末をそこで決める。
        // send 自体が返事を返さない時の上限（保険）も同じ cap。上限の後は「渡せなかった」と同じ結末。
        const cap = o.firstStartedCapMs ?? FIRST_STARTED_CAP_MS;
        const deliverP = deliver(first.text, first.from ?? CENTER, [], true);
        const capped = new Promise<{ ok: boolean; started?: undefined }>((res) => { const t = setTimeout(() => res({ ok: false }), cap); void endedP.then(() => clearTimeout(t)); void deliverP.then(() => clearTimeout(t), () => clearTimeout(t)); });
        const d = await Promise.race([deliverP, capped]);
        if (!d.ok || !d.started) { settleFirst(d.ok); return r; }
        const startedP = d.started;
        void (async () => {
          let capTimer: ReturnType<typeof setTimeout> | undefined;
          const capP = new Promise<{ ok: false }>((res) => { capTimer = setTimeout(() => res({ ok: false }), cap); });
          const st = await Promise.race([startedP.catch(() => ({ ok: false })), endedP.then(() => ({ ok: false })), capP]);
          clearTimeout(capTimer);
          settleFirst(st.ok === true && !stopping);
        })();
      }
      return r;
    },
    async send(text, from = CENTER, attachments = []) {
      return (await sendUser(text, from, attachments)) === "ok";
    },
    sendOutcome: (text, from = CENTER, attachments = []) => sendUser(text, from, attachments),
    // stop を始めた後は、今まで channel が閉じていて not_sent（届かない）。plugin の close より前でも同じにする
    interrupt: () => (stopping ? Promise.resolve({ ok: false, kind: "not_sent", subtype: "interrupt" } as ControlResult) : result("interrupt", () => handle!.interrupt())),
    setModel: (model) => result("set_model", () => handle!.setModel(model)),
    setPermissionMode: (mode) => result("set_permission_mode", () => handle!.setPermissionMode(mode)),
    stop(how) {
      stopping = true;
      if (how?.restarting) restarting = true;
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
