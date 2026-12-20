/**
 * 1 session の stream の process を束ねる（計画の単位 B9）。
 *   起動: guard.claim → driver の起動 → attach → initialize（capabilities）→ ready → 最初の発言。
 *   行: control の行は control-channel、他は normalize → hub.push。session_id を system/init と result から覚える。
 *   状態: ready → busy は center の send と、center の send の無い turn の始まり（command_lifecycle started・peer の発言。B22、
 *     system/init の後の system/status requesting、assistant の出力）。result・command_lifecycle completed で ready。
 *     subagent の行（parent_tool_use_id 在り）では busy にしない（background の subagent は本体の turn が終わった後も行を出し、本体の result は来ない）。
 *   context: result の後に control の get_context_usage を 1 回聞き、context の event を hub に入れる（B10。context-poll.ts）。
 *   落ちた時: 予期しない終了は `--resume <覚えた id>` で 1 回だけ起こし直す（divider restart）。2 回目は failed と notice。
 *   会話の本文は log に出さない。
 */
import { createContextPoll } from "./context-poll.js";
import { claudeUserContent, type UserAttachment } from "./attachment-input.js";
import { createControlChannel, initializeControl, type ControlChannel, type ControlResult, type IncomingControlHandler } from "./control-channel.js";
import type { AskBroker } from "./ask-broker.js";
import type { ClaudeCapabilities } from "./capabilities.js";
import { startClaudeStream, type ClaudeStreamDriver, type ClaudeStreamDriverOptions, type ClaudeStreamExit } from "./claude-stream-driver.js";
import type { ConversationHub } from "./conversation-hub.js";
import { closeOpenTurn } from "./interrupted-turn.js";
import type { BufferBudget } from "./buffer-budget.js";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { appendSent } from "./sent-log.js";
import { createNormalizer, type Normalizer, type NormalizedOutput } from "./normalize.js";
import type { ProcessGuard, GuardClaim } from "./process-guard.js";
import type { ClassifiedStreamLine, ClientRef, ConversationEventBody } from "./types.js";

export type SupervisorState = "starting" | "ready" | "busy" | "stopped" | "failed";
export type SupervisorStartResult = { ok: true } | { ok: false; reason: "running" | "locked" | "spawn" | "initialize" | "state" | "gate"; message?: string };

export interface ConversationSupervisorOptions {
  /** bantou の session 名（guard・hub の key） */
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  claudePath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 送った発言の記録の file（sent-log.ts）。無ければ記録しない */
  sentLog?: string;
  /** buildClaudeStreamArgs の引数（resume は supervisor が決める） */
  stream?: Omit<NonNullable<ClaudeStreamDriverOptions["stream"]>, "resume">;
  prefixArgs?: string[];
  /** 続きにする claude の session id（起動時） */
  resumeSessionId?: string;
  /** 起動後に送る最初の発言（B12: 起動の指示。引数の上限は無い。initialize の後の user の 1 行） */
  firstMessage?: { text: string; from?: ClientRef };
  /** firstMessage の結末（1 回だけ）。true = 送った（最初の turn の始まり）、false = 送れなかった（起動の失敗・関門・止められた・書けない）。 */
  onFirstMessage?: (sent: boolean) => void;
  /** can_use_tool の handler（B7 の AskBroker）。無ければ deny。 */
  onCanUseTool?: IncomingControlHandler;
  /** B7 の AskBroker を繋ぐ口（onCanUseTool が無い時に使い、session_id を渡し、終了・停止で待ちを解く） */
  askBroker?: AskBroker;
  /**
   * 起こす前の関門（B21。launch-gate の runLaunchGate を繋ぐ）。ok でなければ process を起こさず stopped で終える。
   * 起こし直し（予期しない終了）では呼ばない。signal は stop() で abort する。
   */
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** cause = "output": user の行も command_lifecycle も無く、claude の側の行（assistant・partial・init の後の requesting）で busy になった（E2-2） */
  onStateChange?: (state: SupervisorState, prev: SupervisorState, cause?: "output") => void;
  /** claude の session_id が替わった（/clear 等）。prev は前の id（最初は null）。 */
  onSessionId?: (id: string, prev: string | null) => void;
  /** 起こし直した（origin を後の B15 が使う） */
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  initializeTimeoutMs?: number;
  /** claude の stderr の断片（起動の失敗の理由。伏せるのは受け手）。 */
  onStderr?: (text: string) => void;
  /** result の後に get_context_usage を聞くか（既定 true。B10） */
  contextPoll?: boolean;
  /** 起こし直しの上限（既定 1） */
  maxRestarts?: number;
  driverFactory?: (o: ClaudeStreamDriverOptions) => ClaudeStreamDriver;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface ConversationSupervisor {
  start(): Promise<SupervisorStartResult>;
  /** 発言を送る（user の JSON 行）。center が user_message の event を hub に入れる。 */
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): Promise<boolean>;
  interrupt(): Promise<ControlResult>;
  setModel(model: string): Promise<ControlResult>;
  setPermissionMode(mode: string): Promise<ControlResult>;
  stop(): Promise<void>;
  readonly state: SupervisorState;
  readonly sessionId: string | null;
  readonly capabilities: ClaudeCapabilities | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  /**
   * 入力の lock（B12）。最初の turn が始まるまで true（firstMessage が在れば、それを送るまで。無ければ ready まで）。
   * 起動の失敗・止めた時も解く。client の発言（sendMessage）はこれが true の間 locked で断る。center の send は止めない。
   */
  readonly inputLocked: boolean;
}

const CENTER: ClientRef = { kind: "center" };

export function createConversationSupervisor(o: ConversationSupervisorOptions): ConversationSupervisor {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startClaudeStream;
  let state: SupervisorState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeSessionId ?? null;
  let claim: GuardClaim | null = null;
  let driver: ClaudeStreamDriver | null = null;
  let channel: ControlChannel | null = null;
  let normalizer: Normalizer = createNormalizer({ now, sessionId: sessionId ?? "" });
  let stopping = false;
  let restarts = 0;
  /** center の send で無く始まった turn の最中（B22） */
  let selfTurn = false;
  /** 見た assistant の message id（上限つき）。result の後に遅れて来た同じ turn の断片を、新しい turn と取り違えない為 */
  const seenMessageIds = new Set<string>();
  /** 最後の result の後に system/init を見た（turn の始まりの候補。result で消す） */
  let initSeen = false;
  /** stream_event の今の message id（message_start で替わる） */
  let streamingId: string | null = null;
  const gateAbort = new AbortController();
  /** B12: 最初の turn が始まるまでの入力の lock */
  let inputLocked = true;
  let firstSettled = false;
  const settleFirst = (sent: boolean): void => {
    inputLocked = false;
    if (firstSettled || !o.firstMessage) return;
    firstSettled = true;
    try {
      o.onFirstMessage?.(sent);
    } catch (e) {
      log(`conversation-supervisor: 最初の発言の受け手で例外 (${o.session}) ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const contextPoll = o.contextPoll === false ? null : createContextPoll({ request: (st) => control(st), onContext: (b) => pushEvent(b), log });
  o.askBroker?.bindSessionId(() => sessionId ?? "");
  const canUseTool = o.onCanUseTool ?? o.askBroker?.onCanUseTool;

  const setState = (next: SupervisorState, cause?: "output") => {
    if (next === state) return;
    const prev = state;
    state = next;
    o.onStateChange?.(next, prev, cause);
  };

  const pushEvent = (body: ConversationEventBody) => {
    o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId ?? "" } } as NormalizedOutput);
  };

  const rememberSessionId = (id: unknown) => {
    if (typeof id !== "string" || !id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    claim?.attach(driver?.pid ?? 0, id);
    log(`conversation-supervisor: session id changed (${o.session})`);
    o.onSessionId?.(id, prev);
  };

  /** 本体の turn の出力の行の message id。出力で無い行・replay・subagent の行は undefined、id の分からない partial は null。 */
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
    if (line.kind === "result") rememberSessionId(line.line.session_id);
    const out = normalizer.push(line);
    if (out.length) o.hub.push(o.session, out);
    // E2-2: claude が自分で始めた turn（assistant の出力・tool の呼び出し・partial）。replay と、終わった turn の遅れた断片は除く
    const outputId = turnOutputId(line);
    const fresh = outputId !== undefined && outputId !== null && !seenMessageIds.has(outputId);
    if (outputId) {
      seenMessageIds.add(outputId);
      if (seenMessageIds.size > 500) seenMessageIds.delete(seenMessageIds.values().next().value as string);
    }
    // 自分で始めた turn の最初の印（実測 2.1.347）: system/init のすぐ後に system/status requesting。init だけでは busy にしない
    // （/compact・/clear・/model の init には requesting が付かない。requesting だけが遅れて来た物も turn の始まりと見ない）
    if (line.kind === "system" && line.line.subtype === "init") initSeen = true;
    const turnStart = initSeen && line.kind === "system" && line.line.subtype === "status" && line.line.status === "requesting";
    if (line.kind === "result") initSeen = false;
    if (line.kind === "result") selfTurn = false;
    if (line.kind === "result" && state === "busy") setState("ready");
    if (line.kind === "result") contextPoll?.afterTurn();
    // B22: center の send の無い turn（messenger の知らせで claude が自分で始めた turn 等）も状態に出す
    const lifecycle = line.kind === "unknown" && line.line.type === "command_lifecycle" ? (line.line as { state?: unknown }).state : undefined;
    const external = out.some((x) => x.type === "event" && x.event.kind === "user_message");
    if (state === "ready" && (fresh || turnStart || lifecycle === "started" || external)) {
      selfTurn = true;
      setState("busy", lifecycle !== "started" && !external ? "output" : undefined);
    } else if (lifecycle === "completed" && selfTurn) {
      // 遅れて来た completed で center の send の busy を消さない（自分で始めた turn の時だけ）
      selfTurn = false;
      if (state === "busy") setState("ready");
    }
  };

  const onRequest: IncomingControlHandler = async (req) => {
    if (req.subtype === "can_use_tool") {
      if (canUseTool) return canUseTool(req);
      return { ok: true, response: { behavior: "deny", message: "no permission handler" } };
    }
    return { ok: false, error: `unsupported: ${req.subtype}` };
  };

  /** 1 つの process を起こして initialize まで。 */
  const launch = async (resume: string | null): Promise<SupervisorStartResult> => {
    normalizer = createNormalizer({ now, sessionId: sessionId ?? "" });
    streamingId = null;
    initSeen = false;
    let spawnError: Error | null = null;
    const d = factory({
      claudePath: o.claudePath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      stream: { ...(o.stream ?? {}), ...(resume ? { resume } : {}) },
      onLine: (l) => {
        if (driver === d) onLine(l);
      },
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
      },
      ...(o.onStderr ? { onStderr: o.onStderr } : {}),
      log,
    });
    driver = d;
    const ch = createControlChannel({ send: (v) => d.send(v), onRequest, log });
    channel = ch;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error | null)?.message };
    claim!.attach(d.pid, sessionId);
    const init = await initializeControl(ch, {}, o.initializeTimeoutMs ? { timeoutMs: o.initializeTimeoutMs } : undefined);
    if (!init.ok) return { ok: false, reason: "initialize", message: init.message ?? init.kind };
    return { ok: true };
  };

  /** process が終わった: 終わりの知らせの来ない subagent・background の task と、その子の tool_call を閉じる（残すと「実行中」のまま） */
  const closeRunning = () => {
    const out = normalizer.closeRunning();
    if (out.length) o.hub.push(o.session, out);
  };

  const fail = async (code: string, text: string) => {
    pushEvent({ kind: "notice", level: "error", code, text });
    const d = driver;
    driver = null;
    channel?.close("failed");
    channel = null;
    if (d && !d.exited) await d.stop();
    claim?.release();
    claim = null;
    o.budget.setState(o.session, "stopped");
    setState("failed");
    settleFirst(false);
  };

  const onExit = async (e: ClaudeStreamExit) => {
    channel?.close("exited");
    o.askBroker?.cancelAll();
    if (stopping || state === "stopped" || state === "failed") return;
    closeRunning();
    log(`conversation-supervisor: process exited unexpectedly (${o.session}) code=${e.code} signal=${e.signal}`);
    if (restarts >= maxRestarts || !sessionId) {
      driver = null;
      await fail("process_exited", "claude の process が止まりました");
      return;
    }
    restarts++;
    setState("starting");
    // E3-A: 途中で切れた turn に interrupted を 1 回足す（起き直した process はその turn を知らない）
    closeOpenTurn(o.hub, o.session, { sessionId: sessionId ?? "", now });
    // 起こし直し: buffer は残し divider(restart) を入れる（hub 経由で購読者にも届ける）
    pushEvent({ kind: "divider", reason: "restart" });
    o.budget.setState(o.session, "running");
    contextPoll?.reset();
    o.onRestart?.({ attempt: restarts, sessionId });
    const r = await launch(sessionId);
    if (stopping) return;
    if (!r.ok) {
      await fail("restart_failed", "claude の起こし直しに失敗しました");
      return;
    }
    setState("ready");
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    const d = driver;
    if (!d || (state !== "ready" && state !== "busy")) return false;
    const content = claudeUserContent(text, attachments);
    const uuid = randomUUID();
    const ok = d.send({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId ?? "", uuid });
    if (!ok) return false;
    // 起こし直した時の履歴の為に、どの発言にどの画像を付けたか・送り手を記録する（失敗しても発言は止めない）
    appendSent(o.sentLog, { at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from, uuid, ...(sessionId ? { sid: sessionId } : {}) });
    // event には AttachmentRef だけを入れる（base64 は入れない）
    pushEvent({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: state === "busy" });
    selfTurn = false;
    setState("busy");
    return true;
  };

  const control = (subtype: string, body: Record<string, unknown> = {}): Promise<ControlResult> => {
    if (!channel) return Promise.resolve({ ok: false, kind: "not_sent", subtype });
    return channel.request(subtype, body);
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
        if (stopping) {
          settleFirst(false);
          return { ok: false, reason: "state" };
        }
        if (!g.ok) {
          log(`conversation-supervisor: 関門で止めた (${o.session}) ${g.reason}`);
          claim?.release();
          claim = null;
          o.budget.setState(o.session, "stopped");
          setState("stopped");
          settleFirst(false);
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      const r = await launch(o.resumeSessionId ?? null);
      if (stopping) {
        settleFirst(false);
        return { ok: false, reason: "state" };
      }
      if (!r.ok) {
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", "claude の起動に失敗しました");
        return r;
      }
      setState("ready");
      // B12: 起動の指示は initialize の後の user の 1 行（送った = 最初の turn の始まり。そこで lock を解く）
      if (o.firstMessage) {
        const sent = sendUser(o.firstMessage.text, o.firstMessage.from ?? CENTER);
        if (!sent) log(`conversation-supervisor: 最初の発言を書けない (${o.session})`);
        settleFirst(sent);
      } else settleFirst(false);
      return { ok: true };
    },
    send(text, from = CENTER, attachments = []) {
      return Promise.resolve(sendUser(text, from, attachments)); // 同期で書くので、続けて 2 回送っても順は入れ替わらない
    },
    interrupt: () => control("interrupt"),
    setModel: (model) => control("set_model", { model }),
    setPermissionMode: (mode) => control("set_permission_mode", { mode }),
    async stop() {
      if (stopping) return;
      stopping = true;
      gateAbort.abort();
      const d = driver;
      channel?.close("stopped");
      o.askBroker?.cancelAll();
      if (d && !d.exited) await d.stop();
      closeRunning();
      driver = null;
      channel = null;
      claim?.release();
      claim = null;
      o.budget.setState(o.session, "stopped");
      setState("stopped");
      settleFirst(false);
    },
    get state() {
      return state;
    },
    get sessionId() {
      return sessionId;
    },
    get inputLocked() {
      return inputLocked;
    },
    get capabilities() {
      return channel?.capabilities ?? null;
    },
    get pid() {
      return driver?.pid;
    },
    get restarts() {
      return restarts;
    },
  };
}
