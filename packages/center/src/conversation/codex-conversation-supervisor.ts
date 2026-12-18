/**
 * codex の会話の supervisor（計画の単位 X3）。claude の conversation-supervisor.ts と同じ口で、codex app-server（X1 の driver）を束ねる。
 *   起動: guard.claim → (preflight) → driver の起動 → initialize → thread/start（resume なら thread/resume）→ ready → 最初の発言。
 *   発言: idle（ready）なら turn/start、turn 中（busy）なら turn/steer（expectedTurnId = 今の turn）。user_message は center が hub に入れる。
 *   状態: turn/start で busy、turn/completed で ready。center の send の無い turn/started も busy にする。
 *   通知: codex-normalize（X2）→ hub.push。sessionId = codex の thread id。
 *   許可の request: codexRequestToAsk → askBroker（onCanUseTool の待ち）→ askReplyToCodex で答える。ask にしない物は fallbackReply。
 *   落ちた時: 予期しない終了は thread/resume（覚えた thread id）で 1 回だけ起こし直す（divider restart）。2 回目は failed と notice。
 *   permission mode → codex の approvalPolicy・sandbox（次の turn/start に載せる。`PERMISSION_MODE_TO_CODEX`）。
 *   会話の本文は log に出さない。
 */
import { ASK_ANSWER_LISTS, type AskBroker, type AskReply } from "./ask-broker.js";
import { withPathText, type UserAttachment } from "./attachment-input.js";
import {
  fallbackReply,
  startCodexAppServer,
  type CodexAppServerDriver,
  type CodexAppServerDriverOptions,
  type CodexAppServerExit,
  type ServerRequestHandler,
} from "./codex-app-server-driver.js";
import type { AskForApproval, JsonRpcNotification, SandboxMode, ThreadStartParams, UserInput } from "./codex-app-server-types.js";
import { askReplyToCodex, codexRequestToAsk, createCodexNormalizer, LEGACY_APPROVAL_METHODS, type CodexNormalizer } from "./codex-normalize.js";
import type { ControlResult } from "./control-channel.js";
import { appendSent, readSent } from "./sent-log.js";
import { basename } from "node:path";
import { codexTurnsOutputs, createAttachmentMatcher, importHistoryIfEmpty } from "./history-import.js";
import type { ConversationHub } from "./conversation-hub.js";
import type { BufferBudget } from "./buffer-budget.js";
import type { NormalizedOutput } from "./normalize.js";
import type { ProcessGuard, GuardClaim } from "./process-guard.js";
import type { ClientRef, ConversationEventBody } from "./types.js";
import type { SupervisorState, SupervisorStartResult } from "./conversation-supervisor.js";

export type { SupervisorState, SupervisorStartResult };

/**
 * claude の permission mode → codex の approvalPolicy・sandbox。無い mode は unsupported。
 * claude の default は編集もコマンドも問うので、codex では問いの多い untrusted に寄せる。acceptEdits（編集は問わない）は on-request。
 */
export const PERMISSION_MODE_TO_CODEX: Record<string, { approvalPolicy: AskForApproval; sandbox: SandboxMode }> = {
  default: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  acceptEdits: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  plan: { approvalPolicy: "on-request", sandbox: "read-only" },
  bypassPermissions: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

/**
 * turn/start の sandboxPolicy（generate-ts 0.177.4 の SandboxPolicy の全 field）。
 * workspace-write の writableRoots は session の参照フォルダ（TUI の `--add-dir` と同じく書ける dir を足す）。他の mode では足さない。
 */
export const sandboxPolicyOf = (mode: SandboxMode, writableRoots: readonly string[] = [], networkAccess = false): unknown =>
  mode === "read-only"
    ? { type: "readOnly", networkAccess: false }
    : mode === "danger-full-access"
      ? { type: "dangerFullAccess" }
      : { type: "workspaceWrite", writableRoots: [...writableRoots], networkAccess, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

export interface CodexConversationSupervisorOptions {
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  codexPath: string;
  cwd: string;
  /** 保存済みの添付の dir（<workspace>/<session>/attachments）。前の会話の画像を添付の id に突き合わせる */
  attachmentsDir?: string;
  /** 送った発言の記録の file（sent-log.ts）。無ければ記録しない */
  sentLog?: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  extraArgs?: string[];
  /** thread/start（resume）に足す物（model・approvalPolicy・sandbox 等） */
  thread?: Omit<ThreadStartParams, "cwd">;
  /** 書ける root に足す dir（session の参照フォルダ＝TUI の `--add-dir`）。sandbox が workspace-write の時だけ thread/start・turn/start に載せる */
  writableRoots?: readonly string[];
  /**
   * workspace-write の sandboxPolicy の networkAccess（利用者の codex の設定 `sandbox_workspace_write.network_access`。
   * 無ければ codex の既定の false）。permission mode を変えた時の turn/start で利用者の設定を上書きしないため。
   */
  workspaceWriteNetworkAccess?: boolean;
  /** 続きにする codex の thread id（起動時） */
  resumeSessionId?: string;
  firstMessage?: { text: string; from?: ClientRef };
  askBroker?: AskBroker;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onStateChange?: (state: SupervisorState, prev: SupervisorState) => void;
  /** turn/start の結果（ok = codex が turn を受けた）。発言が渡ったかの確定に使う（R35 M3。busy は結果より前に立つ） */
  onTurnStart?: (ok: boolean) => void;
  onSessionId?: (id: string, prev: string | null) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  initializeTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: CodexAppServerDriverOptions) => CodexAppServerDriver;
  clientInfo?: { name: string; version: string };
  now?: () => number;
  log?: (msg: string) => void;
}

export interface CodexConversationSupervisor {
  start(): Promise<SupervisorStartResult>;
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): boolean;
  interrupt(): Promise<ControlResult>;
  setModel(model: string): Promise<ControlResult>;
  setPermissionMode(mode: string): Promise<ControlResult>;
  stop(): Promise<void>;
  readonly state: SupervisorState;
  readonly sessionId: string | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  /** 今の turn の id（turn 中だけ） */
  readonly turnId: string | null;
}

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** onCanUseTool の答え → AskReply（undefined = 取り消し）。 */
function controlToAskReply(r: { ok: boolean; response?: unknown }): AskReply | undefined {
  if (!r.ok || !isRec(r.response)) return undefined;
  const resp = r.response;
  if (resp.behavior === "deny") return { decision: "deny", ...(typeof resp.message === "string" ? { message: resp.message } : {}) };
  if (resp.behavior !== "allow") return undefined;
  const ui = isRec(resp.updatedInput) ? resp.updatedInput : {};
  const lists = (resp as { [ASK_ANSWER_LISTS]?: unknown })[ASK_ANSWER_LISTS];
  if (isRec(lists)) {
    const answers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(lists)) answers[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    return { decision: "answer", answers };
  }
  if (isRec(ui.answers)) {
    const answers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(ui.answers)) answers[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    return { decision: "answer", answers };
  }
  return { decision: "allow", remember: resp.updatedPermissions !== undefined };
}

export function createCodexConversationSupervisor(o: CodexConversationSupervisorOptions): CodexConversationSupervisor {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startCodexAppServer;
  let state: SupervisorState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeSessionId ?? null;
  let claim: GuardClaim | null = null;
  let driver: CodexAppServerDriver | null = null;
  let normalizer: CodexNormalizer = createCodexNormalizer({ now, sessionId: sessionId ?? "" });
  let stopping = false;
  let restarts = 0;
  let turnId: string | null = null;
  let model: string | undefined = typeof o.thread?.model === "string" ? o.thread.model : undefined;
  let perm: { approvalPolicy: AskForApproval; sandbox: SandboxMode } | undefined;
  let askSeq = 0;
  const roots = [...(o.writableRoots ?? [])];
  /** thread/start（resume）: sandbox が workspace-write（未指定は codex の既定に任せ足さない）なら config の sandbox_workspace_write.writable_roots に足す。 */
  const withWritableRoots = <P extends ThreadStartParams>(p: P): P => {
    if (!roots.length || p.sandbox !== "workspace-write") return p;
    const config = isRec(p.config) ? p.config : {};
    const sww = isRec(config.sandbox_workspace_write) ? config.sandbox_workspace_write : {};
    const prev = Array.isArray(sww.writable_roots) ? (sww.writable_roots as unknown[]).filter((x): x is string => typeof x === "string") : [];
    return { ...p, config: { ...config, sandbox_workspace_write: { ...sww, writable_roots: [...new Set([...prev, ...roots])] } } };
  };
  const gateAbort = new AbortController();
  o.askBroker?.bindSessionId(() => sessionId ?? "");

  const setState = (next: SupervisorState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    o.onStateChange?.(next, prev);
  };

  const pushEvent = (body: ConversationEventBody) => {
    o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId ?? "" } } as NormalizedOutput);
  };

  const rememberSessionId = (id: unknown) => {
    if (typeof id !== "string" || !id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    normalizer = createCodexNormalizer({ now, sessionId: id });
    claim?.attach(driver?.pid ?? 0, id);
    o.onSessionId?.(id, prev);
  };

  const onNotification = (n: JsonRpcNotification) => {
    const p = isRec(n.params) ? n.params : {};
    if (n.method === "turn/started") {
      const t = isRec(p.turn) ? p.turn : {};
      if (typeof t.id === "string") turnId = t.id;
      if (state === "ready") setState("busy");
    }
    const out = normalizer.push({ method: n.method, params: n.params });
    if (out.length) o.hub.push(o.session, out);
    if (n.method === "turn/completed") {
      turnId = null;
      if (state === "busy") setState("ready");
    }
  };

  const onServerRequest: ServerRequestHandler = async (req) => {
    if (LEGACY_APPROVAL_METHODS.has(req.method)) return { result: askReplyToCodex(req.method, undefined) };
    const ask = codexRequestToAsk(req.method, req.params);
    if (!ask || !o.askBroker) return fallbackReply(req.method, ask ? "no ask broker" : `unsupported: ${req.method}`);
    const r = await o.askBroker.onCanUseTool({
      requestId: `codex-${++askSeq}-${String(req.id)}`,
      subtype: "can_use_tool",
      request: {
        subtype: "can_use_tool",
        tool_name: ask.toolName,
        input: ask.input,
        ...(ask.description ? { description: ask.description } : {}),
        ...(ask.suggestions !== undefined ? { permission_suggestions: [ask.suggestions] } : {}),
      },
      signal: req.signal,
    });
    return { result: askReplyToCodex(req.method, controlToAskReply(r), req.params) };
  };

  /**
   * thread/resume の答えを取り込むまでの知らせ。codex 0.174.0 は答えより先に知らせ（deprecationNotice 等）を出すので、そのまま hub に入れると
   * 「hub が空」でなくなり、前の会話の取り込みが飛ばされる。取り込んだ後（失敗した時も）に、来た順で流す。
   */
  let held: JsonRpcNotification[] | null = null;
  const releaseHeld = (): void => {
    const list = held;
    held = null;
    for (const n of list ?? []) onNotification(n);
  };
  const launch = async (resume: string | null): Promise<SupervisorStartResult> => {
    held = resume ? [] : null;
    try {
      return await launchOnce(resume);
    } finally {
      releaseHeld();
    }
  };
  const launchOnce = async (resume: string | null): Promise<SupervisorStartResult> => {
    turnId = null;
    let spawnError: Error | null = null;
    const d = factory({
      codexPath: o.codexPath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      extraArgs: o.extraArgs,
      onNotification: (n) => {
        if (driver !== d) return;
        if (held) held.push(n);
        else onNotification(n);
      },
      onServerRequest,
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
      },
      log,
    });
    driver = d;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error | null)?.message };
    claim!.attach(d.pid, sessionId);
    const init = await d.initialize(
      { clientInfo: o.clientInfo ?? { name: "bantou", version: "0" } },
      o.initializeTimeoutMs ? { timeoutMs: o.initializeTimeoutMs } : undefined,
    );
    if (!init.ok) return { ok: false, reason: "initialize", message: init.error?.message ?? init.kind };
    const params = withWritableRoots({ ...(o.thread ?? {}), cwd: o.cwd });
    const t = resume ? await d.threadResume({ ...params, threadId: resume }) : await d.threadStart(params);
    if (!t.ok) return { ok: false, reason: "initialize", message: t.error?.message ?? t.kind };
    rememberSessionId(t.result.thread?.id);
    // E1b: resume で hub に前の会話が無ければ、thread/resume の答えの turns から取り込む
    if (resume) {
      try {
        const matcher = o.attachmentsDir ? await createAttachmentMatcher(o.attachmentsDir) : undefined;
        importHistoryIfEmpty(o.hub, o.session, codexTurnsOutputs((t.result.thread as { turns?: unknown } | undefined)?.turns, sessionId ?? resume, now, matcher, readSent(o.sentLog)));
      } catch (e) {
        log(`codex の前の会話の取り込みに失敗: ${o.session} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ok: true };
  };

  const fail = async (code: string, text: string) => {
    pushEvent({ kind: "notice", level: "error", code, text });
    const d = driver;
    driver = null;
    if (d && !d.exited) await d.stop();
    claim?.release();
    claim = null;
    o.budget.setState(o.session, "stopped");
    setState("failed");
  };

  const onExit = async (e: CodexAppServerExit) => {
    o.askBroker?.cancelAll();
    turnId = null;
    if (stopping || state === "stopped" || state === "failed") return;
    log(`codex-conversation-supervisor: process exited unexpectedly (${o.session}) code=${e.code} signal=${e.signal}`);
    if (restarts >= maxRestarts || !sessionId) {
      driver = null;
      await fail("process_exited", "codex の process が止まりました");
      return;
    }
    restarts++;
    setState("starting");
    pushEvent({ kind: "divider", reason: "restart" });
    o.budget.setState(o.session, "running");
    o.onRestart?.({ attempt: restarts, sessionId });
    const r = await launch(sessionId);
    if (stopping) return;
    if (!r.ok) {
      await fail("restart_failed", "codex の起こし直しに失敗しました");
      return;
    }
    setState("ready");
  };

  /** B14: 画像は UserInput の localImage（codex 0.177.4 の型に在る）、それ以外は path を文に足す。 */
  const input = (text: string, attachments: readonly UserAttachment[] = []): UserInput[] => {
    const body = withPathText(text, attachments.filter((a) => !a.image).map((a) => a.path));
    return [
      ...attachments.filter((a) => a.image).map((a) => ({ type: "localImage" as const, path: a.path })),
      // 文が空（画像だけの発言）なら text は付けない
      ...(body.trim() !== "" || attachments.length === 0 ? [{ type: "text" as const, text: body, text_elements: [] }] : []),
    ];
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    const d = driver;
    const tid = sessionId;
    if (!d || !tid || (state !== "ready" && state !== "busy")) return false;
    appendSent(o.sentLog, { at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from, thread: tid });
    // event には AttachmentRef だけを入れる（base64 は入れない。codex の userMessage の echo は normalize が捨てる）
    pushEvent({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: state === "busy" });
    if (state === "busy" && turnId) {
      const expected = turnId;
      void d.turnSteer({ threadId: tid, input: input(text, attachments), expectedTurnId: expected }).then((r) => {
        if (!r.ok && driver === d) pushEvent({ kind: "notice", level: "warn", code: "steer_failed", text: r.error?.message ?? r.kind });
      });
    } else {
      setState("busy");
      void d
        .turnStart({
          threadId: tid,
          input: input(text, attachments),
          ...(model ? { model } : {}),
          ...(perm ? { approvalPolicy: perm.approvalPolicy, sandboxPolicy: sandboxPolicyOf(perm.sandbox, roots, o.workspaceWriteNetworkAccess === true) } : {}),
        })
        .then((r) => {
          if (driver !== d) return;
          o.onTurnStart?.(r.ok);
          if (r.ok) {
            if (typeof r.result.turn?.id === "string" && state === "busy") turnId ??= r.result.turn.id;
          } else {
            pushEvent({ kind: "notice", level: "error", code: "turn_start_failed", text: r.error?.message ?? r.kind });
            if (state === "busy") setState("ready");
          }
        });
    }
    return true;
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const c = o.guard.claim(o.session);
      if (!c.ok) {
        setState("stopped");
        return { ok: false, reason: c.reason };
      }
      claim = c;
      o.budget.setState(o.session, "running");
      if (o.preflight) {
        const g = await o.preflight(gateAbort.signal);
        if (stopping) return { ok: false, reason: "state" };
        if (!g.ok) {
          claim?.release();
          claim = null;
          o.budget.setState(o.session, "stopped");
          setState("stopped");
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      const r = await launch(o.resumeSessionId ?? null);
      if (stopping) return { ok: false, reason: "state" };
      if (!r.ok) {
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", "codex の起動に失敗しました");
        return r;
      }
      setState("ready");
      if (o.firstMessage) sendUser(o.firstMessage.text, o.firstMessage.from ?? CENTER);
      return { ok: true };
    },
    send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    async interrupt() {
      const d = driver;
      if (!d || !sessionId || !turnId) return { ok: false, kind: "not_sent", subtype: "interrupt" };
      const r = await d.turnInterrupt({ threadId: sessionId, turnId });
      return r.ok ? { ok: true, response: r.result } : { ok: false, kind: "error", subtype: "interrupt", message: r.error?.message ?? r.kind };
    },
    async setModel(m) {
      model = m;
      return { ok: true, response: { model: m, appliesTo: "next turn/start" } };
    },
    async setPermissionMode(mode) {
      const p = PERMISSION_MODE_TO_CODEX[mode];
      if (!p) return { ok: false, kind: "error", subtype: "set_permission_mode", message: `unsupported: ${mode}` };
      perm = p;
      return { ok: true, response: { mode, ...p, appliesTo: "next turn/start" } };
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      gateAbort.abort();
      const d = driver;
      o.askBroker?.cancelAll();
      if (d && !d.exited) await d.stop();
      driver = null;
      turnId = null;
      claim?.release();
      claim = null;
      o.budget.setState(o.session, "stopped");
      setState("stopped");
    },
    get state() {
      return state;
    },
    get sessionId() {
      return sessionId;
    },
    get pid() {
      return driver?.pid;
    },
    get restarts() {
      return restarts;
    },
    get turnId() {
      return turnId;
    },
  };
}
