/**
 * 契約の対話の側（Claude）。center の conversation-supervisor が持つ provider の側の仕事（状態・session id・起こし直し・
 * 許可の問い・添付・context の問い合わせ）を、利用者に見える動きを変えずに plugin の側へ置く。
 * - 許可の問い（can_use_tool）は deps.approval へ渡す。run の終了・中断（signal）は問いの signal に伝える。
 * - 認証の home・env は request.env をそのまま子へ渡す（足し引きしない。親の claude の印を外すのは driver の今の動き）。
 * - 失敗は契約の error の code に対応させる（実行 file が無い = executable_missing、認証切れ = auth_missing、
 *   session が無い = session_missing、子の異常終了 = crashed）。
 * - 落ちた時: 起動が済んでいれば、理由に依らず 1 回だけ `--resume` で起こし直す。失敗の理由は、もう起こし直せずに終わる時の終端にだけ使う。
 * center の会話・一時チャットは、共通の管理（conversation/agent-conversation.ts）からこれを使う。
 */
import type { AgentDeps, AgentHandle, HandleCapabilities, RunRequest, SendReceipt, RunInput } from "../../runtime/index.ts";
import type { RunEnd, RunErrorCode, RuntimeEvent } from "../../runtime/index.ts";
import { AgentRuntimeError } from "../../runtime/index.ts";
import { conversationStopStages } from "../../runtime/process/index.ts";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { claudeContentOf } from "./attachment-input.js";
import { AUTH_RE, modelRefusalText, modelRefusalTextFromToken, resultReasonToken } from "./errors.js";
import { buildMcpConfig } from "./mcp.js";
import { createContextPoll } from "./context-poll.js";
import { createControlChannel, initializeControl, type ControlChannel, type ControlResult } from "./control-channel.js";
import { createSendOrder } from "../shared/send-order.js";
import { createNormalizer, INTERRUPTED_TEXT, type Normalizer } from "./normalize.js";
import { startClaudeStream, type ClaudeStreamDriver, type ClaudeStreamExit } from "./stream-driver.js";
import type { ClassifiedStreamLine } from "./stream-types.js";

export type InteractiveDeps = AgentDeps & {
  /** claude の実行 file（解決済み）。無ければ `resolveClaude` で start の中で解く。 */
  claudePath?: string;
  /** 実行 file を解く（plugin が 1 つの口から渡す）。null = 見つからない。 */
  resolveClaude?: () => Promise<string | null>;
  /** 実行 file の前に足す引数（test で偽の script を node に渡す等）。 */
  prefixArgs?: string[];
  /** initialize の時間切れ（ms）。既定は control-channel の既定（30 秒）。 */
  initializeTimeoutMs?: number;
  /** 起こし直しの上限（既定 1） */
  maxRestarts?: number;
  /** false = result の後の get_context_usage を送らない（test 用。既定 true）。 */
  contextPoll?: boolean;
  /** stream の driver の作り方（test の差し替え。既定 startClaudeStream）。 */
  driverFactory?: typeof startClaudeStream;
  /** 画像を content に入れる上限（byte）。test 用。 */
  maxImageBytes?: number;
  /** ready（最初の idle）までの send を待たせる上限（ms）。既定 60 秒。 */
  sendWaitMs?: number;
};

const SESSION_RE = /no conversation found/i;
/** 失敗の知らせの文。理由が在れば添える（1 つの失敗に知らせは 1 件。理由の分からない文だけを残さない） */
const withReason = (text: string, reason: string | undefined): string => (reason ? `${text}（${reason}）` : text);
const RESTART_INTERRUPT_REASON = "restart";
const RESTART_INTERRUPT_TEXT = "再起動で中断した";

const CAPABILITIES: HandleCapabilities = {
  interrupt: true, setModel: "now", setPermissionMode: "now", steer: true, images: true, contextUsage: true, resume: true,
};

const askKind = (toolName: string): "permission" | "question" | "plan" =>
  toolName === "AskUserQuestion" ? "question" : toolName === "ExitPlanMode" ? "plan" : "permission";
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const labels = (v: string | readonly string[]): string[] => (typeof v === "string" ? [v] : [...v]);

/** 制御の失敗 → 契約の error（supervisor が返していた ControlResult の kind に対応）。 */
function controlError(r: Extract<ControlResult, { ok: false }>): AgentRuntimeError {
  const msg = `${r.subtype}: ${r.kind}${r.message ? ` (${r.message})` : ""}`;
  if (r.kind === "unsupported") return new AgentRuntimeError("unsupported_operation", msg, "claude");
  if (r.kind === "not_sent" || r.kind === "exited" || r.kind === "cancelled") return new AgentRuntimeError("run_closed", msg, "claude");
  return new AgentRuntimeError("plugin_error", msg, "claude");
}

type SState = "starting" | "ready" | "busy" | "stopped" | "failed";

export function startInteractive(deps: InteractiveDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  const startedAt = Date.now();
  const queue: RuntimeEvent[] = [];
  const waiters: ((r: IteratorResult<RuntimeEvent>) => void)[] = [];
  const maxRestarts = deps.maxRestarts ?? 1;
  let ended = false;
  let finished = false;
  let closing = false;
  // send の返事より前に、その発言が原因の event を出さない為に、返事の後まで預かる
  let held: RuntimeEvent[] | null = null;
  const readyWake: (() => void)[] = [];
  const wakeReady = () => { for (const f of readyWake.splice(0)) f(); };
  let launches = 0;
  const hooks = request.hooks;
  const hook = (f: (() => void) | undefined) => { try { f?.(); } catch (e) { deps.logger.debug(`claude interactive: hook が投げた: ${e instanceof Error ? e.name : "error"}`); } };
  let sessionId: string | undefined = request.resumeRef;
  let finalText: string | undefined;
  /**
   * 今の turn の失敗（失敗の result・認証切れ）。もう起こし直せずに終わる時の理由にだけ使い、起こし直すかどうかには使わない。
   * 利用者の中断は失敗ではない。次の turn が始まった・成功した・起こし直した時に消す（古い理由で終わらない）。
   */
  let failure: { code: RunErrorCode; message: string } | undefined;
  /** 最初の起動（initialize）が済んだ。済む前に落ちたら、起こし直さず起動の失敗にする */
  let launched = false;
  let spawnError: Error | undefined;
  let stderrTail = "";
  let normalizer: Normalizer = createNormalizer({ sessionId: sessionId ?? "", modelValue: request.modelValue });
  const abort = new AbortController();
  let channel: ControlChannel | undefined;
  let driver: ClaudeStreamDriver | undefined;
  let state: SState = "starting";
  let restarts = 0;
  // 状態（status event の元）。busy の時だけ running / waiting_ask、ready は idle
  let askPending = 0;
  let lastStatus: string | null = null;
  // center の send の無い turn の判定（supervisor の onLine と同じ）
  let selfTurn = false;
  const seenMessageIds = new Set<string>();
  let initSeen = false;
  let streamingId: string | null = null;
  // 途切れた turn を閉じる為の追跡（hub を読めないので plugin が持つ）
  let turnOpen = false;
  const openCalls = new Map<string, string | undefined>();

  const emit = (e: RuntimeEvent) => {
    if (held) { held.push(e); return; }
    if (ended) return;
    if (e.kind === "run_end") ended = true;
    const w = waiters.shift();
    if (w) w({ value: e, done: false });
    else queue.push(e);
    if (ended) for (const x of waiters.splice(0)) x({ value: undefined, done: true });
  };

  const bodyOf = (e: { at: number; sessionId: string } & Record<string, unknown>): RuntimeEvent => {
    const { at: _a, sessionId: _s, ...body } = e;
    return body as unknown as RuntimeEvent;
  };

  /** normalizer の出力を流し、turn の追跡を更新する。 */
  const emitBody = (b: RuntimeEvent) => {
    if (b.kind === "turn_end") { turnOpen = false; openCalls.clear(); }
    else if (b.kind === "tool_call") { if (!b.parentToolUseId) turnOpen = true; openCalls.set(b.toolUseId, b.parentToolUseId); }
    else if (b.kind === "tool_result") { openCalls.delete(b.toolUseId); if (!b.parentToolUseId) turnOpen = true; }
    else if (b.kind === "assistant_block" || b.kind === "user_message") { if (!("parentToolUseId" in b && b.parentToolUseId)) turnOpen = true; }
    emit(b);
  };

  const status = (cause?: "output") => {
    const next = state === "busy" ? (askPending > 0 ? "waiting_ask" : "running") : state === "ready" ? "idle" : null;
    if (!next || next === lastStatus) return;
    lastStatus = next;
    // 画面への記録は stream の init の status（record）が turn ごとに 1 つ出すので、ここの running は状態だけを動かす
    emit({ kind: "status", state: next, ...(cause ? { cause } : {}), ...(next === "running" ? { stateOnly: true as const } : {}) });
  };
  const setState = (next: SState, cause?: "output") => {
    if (next === state) return;
    state = next;
    if (next === "busy") failure = undefined;
    if (next !== "ready" && next !== "busy") lastStatus = null;
    status(cause);
    wakeReady();
  };

  const rememberSessionId = (id: unknown) => {
    if (typeof id !== "string" || !id || id === sessionId) return;
    const prev = sessionId ?? null;
    sessionId = id;
    emit({ kind: "provider_session", id, prev });
  };

  const control = (subtype: string, body: Record<string, unknown> = {}): Promise<ControlResult> => {
    if (!channel) return Promise.resolve({ ok: false, kind: "not_sent", subtype });
    return channel.request(subtype, body);
  };
  /** 最初の子の control の口が開くまで（実行 file を確かめる間）。準備（initialize）の答えは待たない */
  let channelOpen!: () => void;
  const channelReady = new Promise<void>((r) => { channelOpen = r; });
  const order = createSendOrder((waiting) => emit({ kind: "send_wait", waiting }));
  /** 操作を claude へ渡す。口が開く前・終わった後は run_closed */
  const operate = (subtype: string, body: () => Record<string, unknown>): Promise<ControlResult> =>
    order.op(() => control(subtype, body()), { open: channelReady });
  const contextPoll = createContextPoll({ request: (st) => control(st), onContext: (b) => emit(b), log: (m) => deps.logger.debug(m) });

  const turnOutputId = (line: ClassifiedStreamLine): string | null | undefined => {
    if ((line.line as { parent_tool_use_id?: unknown }).parent_tool_use_id) return undefined;
    if (line.kind === "assistant") {
      if ((line.line as { isReplay?: unknown }).isReplay) return undefined;
      return typeof line.line.message.id === "string" && line.line.message.id ? line.line.message.id : (line.line.uuid ?? null);
    }
    if (line.kind === "stream_event") {
      const ev = line.line.event as { type: string; message?: { id?: unknown } };
      if (ev.type === "message_start") streamingId = typeof ev.message?.id === "string" ? ev.message.id : null;
      return streamingId;
    }
    return undefined;
  };

  const onLine = (line: ClassifiedStreamLine) => {
    if (channel?.handleLine(line)) return;
    if (line.kind === "system" && line.line.subtype === "init") rememberSessionId(line.line.session_id);
    if (line.kind === "result") {
      rememberSessionId(line.line.session_id);
      if (typeof line.line.result === "string") finalText = line.line.result;
      const sub = line.line.subtype;
      if (line.line.is_error === true || (typeof sub === "string" && sub !== "success")) {
        const t = typeof line.line.result === "string" && line.line.result.trim() !== "" ? line.line.result.trim()
          : Array.isArray(line.line.errors) ? line.line.errors.filter((x): x is string => typeof x === "string").join("; ") : "";
        // 決め D130: モデルの断りの result は、提供元の文を載せず決まった文にする（値が無い時は値なしの決まった文）
        // 決め D132: 判定（auth・モデルの断り）は result の元の文の token で行う。決まった文（起動の値入り）には掛けない。
        // モデルの断りの時は run_end の finalText にも提供元の文を残さない（error の run_end の finalText は、受け手（plugin.ts は ok の時だけ読む）が使わない）
        const token = t ? resultReasonToken(t, request.modelValue) : "";
        const refused = token.startsWith("model_refused:");
        const msg = refused
          ? (modelRefusalTextFromToken(token, request.modelValue) ?? "claude がモデルを使えないと答えた。session の設定でモデルを選び直す")
          : t || "claude が error の result を返した";
        failure = { code: refused ? "provider_error" : AUTH_RE.test(msg) ? "auth_missing" : "provider_error", message: msg };
        if (refused) finalText = undefined;
      } else failure = undefined;
    }
    const out = normalizer.push(line);
    let external = false;
    for (const o of out) {
      if (o.type !== "event") continue;
      if (o.event.kind === "notice" && o.event.code === "auth_required") failure = { code: "auth_missing", message: o.event.text };
      if (o.event.kind === "turn_end" && o.event.result === "interrupted") failure = undefined; // 利用者の中断（CLI は is_error で返す）
      if (o.event.kind === "user_message") external = true;
      const body = bodyOf(o.event);
      emitBody(body.kind === "status" ? { ...body, record: true } : body);
    }
    const outputId = turnOutputId(line);
    const fresh = outputId !== undefined && outputId !== null && !seenMessageIds.has(outputId);
    if (outputId) {
      seenMessageIds.add(outputId);
      if (seenMessageIds.size > 500) seenMessageIds.delete(seenMessageIds.values().next().value as string);
    }
    if (line.kind === "system" && line.line.subtype === "init") initSeen = true;
    const turnStart = initSeen && line.kind === "system" && line.line.subtype === "status" && line.line.status === "requesting";
    if (line.kind === "result") { initSeen = false; selfTurn = false; }
    if (line.kind === "result" && state === "busy") setState("ready");
    if (line.kind === "result" && deps.contextPoll !== false) contextPoll.afterTurn();
    const lifecycle = line.kind === "unknown" && line.line.type === "command_lifecycle" ? (line.line as { state?: unknown }).state : undefined;
    if (state === "ready" && (fresh || turnStart || lifecycle === "started" || external)) {
      selfTurn = true;
      // 出力で始まった turn だけ cause: "output"（/compact などの lifecycle と外から来た発言は付けない）
      setState("busy", lifecycle !== "started" && !external ? "output" : undefined);
    } else if (lifecycle === "completed" && selfTurn) {
      selfTurn = false;
      if (state === "busy") setState("ready");
    }
  };

  const onRequest = async (req: Parameters<NonNullable<Parameters<typeof createControlChannel>[0]["onRequest"]>>[0]) => {
    if (req.subtype !== "can_use_tool") return { ok: false as const, error: `unsupported: ${req.subtype}` };
    const body = req.request as { tool_name?: string; input?: unknown; permission_suggestions?: unknown; description?: unknown };
    const toolName = String(body.tool_name ?? "");
    const kind = askKind(toolName);
    const input = isRecord(body.input) ? body.input : {};
    const merged = new AbortController();
    const fwd = () => merged.abort();
    req.signal.addEventListener("abort", fwd, { once: true });
    abort.signal.addEventListener("abort", fwd, { once: true });
    askPending++;
    status();
    const askId = launches > 1 ? `${req.requestId}~${launches}` : req.requestId;
    emit({ kind: "ask_order", askId }); // 先に出した説明の文・道具の行の後で、問いが見える
    try {
      const d = await deps.approval({
        askId, inOrder: true, toolName, input: body.input, mode: request.mode, signal: merged.signal, kind,
        ...(body.permission_suggestions !== undefined ? { suggestions: body.permission_suggestions } : {}),
        ...(typeof body.description === "string" && body.description !== "" ? { description: body.description } : {}),
      });
      if (d.decision === "allow") {
        if (kind === "question") return { ok: true as const, response: { behavior: "deny", message: "denied" } };
        const response: Record<string, unknown> = { behavior: "allow", updatedInput: d.updatedInput ?? input };
        const sg = body.permission_suggestions;
        if (d.remember && kind === "permission" && Array.isArray(sg) && sg.length > 0) response.updatedPermissions = sg;
        return { ok: true as const, response };
      }
      if (d.decision === "answer") {
        if (kind !== "question" || !isRecord(d.answers)) return { ok: true as const, response: { behavior: "deny", message: "denied" } };
        const joined: Record<string, string> = {};
        for (const [q, v] of Object.entries(d.answers)) joined[q] = labels(v).join(", ");
        return { ok: true as const, response: { behavior: "allow", updatedInput: { ...input, answers: joined } } };
      }
      return { ok: true as const, response: { behavior: "deny", message: d.reason || "ユーザーが拒否しました" } };
    } catch {
      return { ok: true as const, response: { behavior: "deny", message: "approval failed" } };
    } finally {
      askPending--;
      status();
      req.signal.removeEventListener("abort", fwd);
      abort.signal.removeEventListener("abort", fwd);
    }
  };

  const resolveClaude = async (): Promise<string | null> => {
    const p = deps.claudePath ?? (await deps.resolveClaude?.().catch(() => null)) ?? null;
    // 裸の名前（claude）は PATH で探すので、spawn に任せる（無ければ ENOENT で分かる）。絶対 path だけ先に確かめる
    if (!p || (deps.claudePath !== undefined && isAbsolute(p) && !(await deps.fs.exists(p).catch(() => true)))) return null;
    return p;
  };
  let claudePath: string | null = null;

  const streamOpts = (resume: string | undefined) => {
    const po = request.providerOptions?.claude;
    return {
      ...(resume ? { resume } : {}),
      permissionMode: request.permissionPolicy.mode,
      ...(request.modelValue ? { model: request.modelValue } : {}),
      ...((po?.appendSystemPrompt ?? request.instructions) ? { appendSystemPrompt: po?.appendSystemPrompt ?? request.instructions } : {}),
      ...(po?.pluginDirs ? { pluginDirs: po.pluginDirs } : {}),
      mcpConfig: po?.mcpConfig !== undefined ? po.mcpConfig : request.mcpServers && request.mcpServers.length > 0 ? buildMcpConfig(request.mcpServers) : null,
      ...(po?.settings !== undefined ? { settings: po.settings } : {}),
    };
  };

  /** 1 つの process を起こして initialize まで。 */
  const launch = async (resume: string | undefined): Promise<{ ok: true } | { ok: false; code: RunErrorCode; message: string }> => {
    launches++;
    stderrTail = ""; // 今回の起動の stderr だけを見る（前の起動の古い警告を、後の crash に付けない）
    normalizer = createNormalizer({ sessionId: sessionId ?? "", modelValue: request.modelValue });
    streamingId = null;
    initSeen = false;
    const d = (deps.driverFactory ?? startClaudeStream)({
      claudePath: claudePath!,
      cwd: request.cwd,
      env: request.env,
      prefixArgs: deps.prefixArgs,
      stream: streamOpts(resume),
      onLine: (l) => { if (driver === d) onLine(l); },
      onRawLine: (t) => hook(() => hooks?.onRawLine?.(t)),
      onExit: (e) => { if (driver === d) { hook(() => hooks?.onExit?.(d.pid)); void onExit(e); } else hook(() => hooks?.onExit?.(d.pid)); },
      onError: (e) => { spawnError = e; },
      onStderr: (t) => { if (driver === d) stderrTail = (stderrTail + t).slice(-2000); },
      ...conversationStopStages(request.closeGraceMs),
    });
    driver = d;
    const ch = createControlChannel({ send: (v) => d.send(v), onRequest, log: (m) => deps.logger.debug(m) });
    channel = ch;
    channelOpen();
    if (d.pid === undefined && !spawnError) await new Promise<void>((r) => setImmediate(r)); // 起こせなかった理由（error）は、spawn の次の tick に来る
    if (d.pid === undefined || spawnError) return { ok: false, ...spawnFailure(spawnError ??= new Error("spawn")) };
    const pid = d.pid;
    hook(() => hooks?.onSpawn?.({ pid, pgid: pid }));
    const init = await initializeControl(ch, {}, deps.initializeTimeoutMs ? { timeoutMs: deps.initializeTimeoutMs } : undefined);
    if (!init.ok) {
      const why = init.kind === "timeout" ? `claude の準備の答えが来ない: ${init.message ?? ""}` : init.kind === "exited" ? "claude が準備の途中で終わった" : `claude の準備に失敗した: ${init.message ?? init.kind}`;
      return { ok: false, code: "crashed", message: why };
    }
    return { ok: true };
  };

  /** 子の終わり方 → 契約の error（stderr の本文は出さない。秘密が混じりうる） */
  const exitError = (e: ClaudeStreamExit): { code: RunErrorCode; message: string } => {
    if (e.code !== 0 && AUTH_RE.test(stderrTail)) return { code: "auth_missing", message: `claude にログインしていない (code=${e.code} signal=${e.signal})` };
    if (e.code !== 0 && SESSION_RE.test(stderrTail)) return { code: "session_missing", message: `続きにする会話が無い (code=${e.code} signal=${e.signal})` };
    const why = modelRefusalText(stderrTail, request.modelValue);
    return { code: "crashed", message: `claude が終わった (code=${e.code} signal=${e.signal})${why ? `: ${why}` : ""}` };
  };
  const spawnFailure = (e: Error): { code: RunErrorCode; message: string } => {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? { code: "executable_missing", message: "claude の実行 file が見つからない" }
      : code === "EACCES" ? { code: "permission_denied", message: "claude の実行 file を動かす権限が無い" }
      : { code: "crashed", message: `claude を起こせない: ${code ?? e.name}` };
  };
  /** 最初の起動の失敗の知らせ（1 件） */
  const noticeStartFailure = (reason: string) =>
    emit({ kind: "notice", level: "error", code: spawnError ? "spawn_failed" : "initialize_failed", text: withReason("claude の起動に失敗しました", spawnError ? spawnFailure(spawnError).message : reason) });

  const closeRunning = () => {
    for (const o of normalizer.closeRunning()) if (o.type === "event") emitBody(bodyOf(o.event));
  };

  /** 途中で切れた turn に interrupted を 1 回足す（動作中の tool_call は error の tool_result で閉じる）。 */
  const closeOpenTurn = (wasBusy: boolean) => {
    if (!turnOpen && !wasBusy && openCalls.size === 0) return;
    for (const [id, parent] of [...openCalls]) {
      emit({ kind: "tool_result", toolUseId: id, content: RESTART_INTERRUPT_TEXT, isError: true, outcome: "interrupted", ...(parent ? { parentToolUseId: parent } : {}) });
    }
    openCalls.clear();
    turnOpen = false;
    emit({ kind: "turn_end", result: "interrupted", reason: RESTART_INTERRUPT_REASON });
  };

  /** 起動・起こし直しの失敗で、止められる前に終わりの理由を決めた（driver.stop の間に close が来ても、失敗の理由を残す） */
  let decidedFailure = false;
  const finish = (exit: ClaudeStreamExit | null) => {
    if (ended || finished) return;
    finished = true;
    signal.removeEventListener("abort", onAbort);
    flushHeld(); // 送った直後に終わった時、預かった event と終端を残さない
    closeRunning();
    // 本体の turn の、結果の来ない道具も閉じる（途切れた turn の turn_end は host が足す）
    for (const [id, parent] of [...openCalls]) emitBody({ kind: "tool_result", toolUseId: id, content: INTERRUPTED_TEXT, isError: true, outcome: "interrupted", ...(parent ? { parentToolUseId: parent } : {}) });
    state = "stopped";
    wakeReady();
    channelOpen();
    abort.abort();
    channel?.close("exit");
    let result: RunEnd["result"];
    const base = { ...(sessionId ? { providerSessionId: sessionId } : {}), ...(finalText !== undefined ? { finalText } : {}), durationMs: Date.now() - startedAt };
    if (spawnError) {
      result = { ...base, outcome: "error", error: spawnFailure(spawnError) };
    } else if ((closing || signal.aborted) && !decidedFailure) {
      result = { ...base, outcome: "cancelled", signal: exit?.signal ?? null };
    } else if (failure) {
      result = { ...base, outcome: "error", error: failure };
    } else if (exit) {
      // 予期しない終了（code 0 でも対話の process は終わらない）
      result = { ...base, outcome: "error", signal: exit.signal, error: exitError(exit) };
    } else {
      result = { ...base, outcome: "ok" };
    }
    emit({ kind: "run_end", result, ...(decidedFailure && result.outcome === "error" ? { decidedBeforeStop: true as const } : {}) });
  };

  const onExit = async (e: ClaudeStreamExit) => {
    channel?.close("exited");
    if (closing || signal.aborted || ended || state === "stopped" || state === "failed") return finish(e);
    closeRunning();
    if (!launched || restarts >= maxRestarts || !sessionId) {
      const restarting = launched && state === "starting";
      state = "failed";
      // 終わりの理由を知らせる（1 件。host は同じ失敗を重ねて知らせない）
      if (!launched) noticeStartFailure(exitError(e).message);
      else if (restarting) emit({ kind: "notice", level: "error", code: "restart_failed", text: withReason("claude の起こし直しに失敗しました", exitError(e).message) });
      else emit({ kind: "notice", level: "error", code: "process_exited", text: withReason("claude の process が止まりました", failure?.message) });
      return finish(e);
    }
    restarts++;
    failure = undefined; // 落ちる前の turn の失敗は、起こし直しの間・後の終わりの理由にしない
    const wasBusy = state === "busy";
    setState("starting");
    closeOpenTurn(wasBusy);
    emit({ kind: "divider", reason: "restart", attempt: restarts });
    contextPoll.reset();
    stderrTail = "";
    const r = await launch(sessionId);
    if (closing || signal.aborted || ended) return;
    if (!r.ok) {
      state = "failed";
      const text = withReason("claude の起こし直しに失敗しました", r.message);
      emit({ kind: "notice", level: "error", code: "restart_failed", text });
      failure = { code: r.code, message: text };
      decidedFailure = true;
      if (driver && !driver.exited) await driver.stop();
      return finish(null);
    }
    setState("ready");
  };

  /** ready（最初の idle・起こし直しの後の idle）まで待たせる。止めた・落ちた・上限で必ず決着する。 */
  const awaitReady = async (): Promise<"ready" | "closed" | "timeout"> => {
    const deadline = Date.now() + (deps.sendWaitMs ?? 60_000);
    for (;;) {
      if (state === "ready" || state === "busy") return "ready";
      if (ended || finished || closing || state === "stopped" || state === "failed") return "closed";
      const left = deadline - Date.now();
      if (left <= 0) return "timeout";
      await new Promise<void>((res) => {
        const t = setTimeout(() => { const i = readyWake.indexOf(wake); if (i >= 0) readyWake.splice(i, 1); res(); }, left);
        t.unref?.();
        const wake = () => { clearTimeout(t); res(); };
        readyWake.push(wake);
      });
    }
  };

  const flushHeld = () => {
    const h = held;
    held = null;
    for (const e of h ?? []) emit(e);
  };

  const sendUser = async (input: RunInput): Promise<SendReceipt> => {
    // 添付の不正（読めない・大きすぎる・多すぎる）は invalid_request で断る（center が今、送る前に断っている物）
    const content = await claudeContentOf(input.text, input.attachments, deps.maxImageBytes);
    const w = state === "ready" || state === "busy" ? "ready" : await order.peer(awaitReady(), !launched);
    if (w === "closed") return { accepted: false, code: "crashed", reason: "claude の process が終わっている" };
    if (w === "timeout") return { accepted: false, code: "timed_out", reason: "claude の起動を待ちきれない" };
    const d = driver;
    const uuid = randomUUID();
    if (!d || !d.send({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId ?? "", uuid })) {
      return { accepted: false, code: "crashed", reason: "claude へ書けなかった" };
    }
    const queued = state === "busy";
    // その発言が原因の event（status: running など）は、返事の後に出す
    held = held ?? [];
    selfTurn = false;
    setState("busy");
    setImmediate(flushHeld);
    return { accepted: true, queued, ref: { uuid } };
  };

  const start = async () => {
    claudePath = await resolveClaude();
    if (closing || ended) return;
    if (!claudePath) {
      spawnError = Object.assign(new Error("not found"), { code: "ENOENT" });
      noticeStartFailure("");
      return finish(null);
    }
    const r = await launch(request.resumeRef);
    if (closing || ended) return;
    if (!r.ok) {
      state = "failed";
      noticeStartFailure(r.message);
      failure = { code: r.code, message: r.message };
      decidedFailure = true;
      if (driver && !driver.exited) await driver.stop();
      return finish(null);
    }
    launched = true;
    setState("ready");
  };

  /** 止める。2 度目以降（abort と close が続けて来る）も、終わりの event を出し終えるまで待てる様に、同じ Promise を返す。 */
  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> => (stopping ??= (async () => {
    closing = true;
    state = "stopped";
    wakeReady();
    // 先に口を閉じる: 待っている問いはすぐ取り消し、その答え（deny）は claude へ書かない。新しい問いも受けない
    channel?.close("stopped");
    abort.abort();
    if (driver && !driver.exited) await driver.stop();
    finish(null);
  })());

  const onAbort = () => void stop();
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  const ready = start().catch((e) => {
    failure = { code: "crashed", message: e instanceof Error ? e.name : "error" };
    finish(null);
  });

  void ready;

  return {
    capabilities: CAPABILITIES,
    events: {
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            const q = queue.shift();
            if (q) return Promise.resolve({ value: q, done: false });
            if (ended) return Promise.resolve({ value: undefined, done: true });
            return new Promise((r) => waiters.push(r));
          },
        };
      },
    },
    send(input) {
      return order.send(() => sendUser(input));
    },
    async interrupt() {
      // 終わった・終わりかけは run_closed（今は channel が閉じて not_sent / exited の失敗）。待機中だけが not_running
      if (ended || finished || closing || state === "stopped" || state === "failed") throw new AgentRuntimeError("run_closed", "interrupt: run is closed", "claude");
      // 準備の間・待機中も claude へは送る（待機中に動いている background の subagent・task を止める。旧い管理も送っていた）。止める turn は無いので、届いても not_running
      const r = await operate("interrupt", () => ({}));
      if (!r.ok) throw controlError(r);
      if (state !== "busy") throw new AgentRuntimeError("not_running", "interrupt: 止める turn が無い", "claude");
    },
    async setModel(modelValue) {
      const r = await operate("set_model", () => (modelValue ? { model: modelValue } : {}));
      if (!r.ok) throw controlError(r);
    },
    async setPermissionMode(mode) {
      const r = await operate("set_permission_mode", () => ({ mode }));
      if (!r.ok) throw controlError(r);
    },
    close: stop, // 起動の途中でも待たずに止める
  };
}
