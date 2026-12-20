/**
 * codex の対話の session（app-server の process・thread・turn・起こし直し）。hub・保存・画面の状態は持たない。
 *   持つ物: app-server の起動・initialize・thread/start（resume）・turn/start・turn/steer・turn/interrupt・通知の正規化・
 *           許可の問い → 1 つの関数（`hooks.ask`）への変換と返事・取り消し・app-server が落ちた時の 1 回の起こし直し・状態（busy / ready）。
 *   持たない物（center か呼び手）: hub・ask-broker・添付の保存・process-guard・session の一覧と保存・状態の表示。呼び手は `hooks` で受ける。
 * 会話の本文は log に出さない。
 */
import { fallbackReply, RPC_INVALID_REQUEST, startCodexAppServer, type CodexAppServerDriver, type CodexAppServerDriverOptions, type CodexAppServerExit, type RpcResult, type ServerRequestHandler } from "./app-server-driver.js";
import type { AskForApproval, JsonRpcNotification, SandboxMode, ThreadStartParams, UserInput } from "./app-server-types.js";
import { PERMISSION_MODE_TO_CODEX } from "./launch.js";
import { askReplyToCodex, codexRequestToAsk, createCodexNormalizer, LEGACY_APPROVAL_METHODS, type AskReply, type CodexAskContent, type CodexNormalizer, type NormalizedOutput } from "./normalize.js";

export type CodexSessionState = "starting" | "ready" | "busy" | "stopped" | "failed";
export type CodexStartResult = { ok: true } | { ok: false; reason: "spawn" | "initialize" | "state"; message?: string; phase?: "initialize" | "thread"; rpcKind?: string; rpcError?: { code: number; message: string; data?: unknown } };
export type CodexControlResult = { ok: true; response: unknown } | { ok: false; kind: "error" | "not_sent"; subtype: string; message?: string };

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

/** 許可の問い（app-server の request を ask の形にした物）。signal は app-server が問いを取り消した時（process の終了を含む）に abort される。 */
export type CodexAskRequest = { requestId: string; method: string; ask: CodexAskContent; signal: AbortSignal };

export type CodexSessionHooks = {
  /** 正規化した出力（hub に入れる物）。 */
  onOutputs(outs: NormalizedOutput[]): void;
  onState?(state: CodexSessionState, prev: CodexSessionState): void;
  /** thread の id が決まった（pid は子の pid）。guard の attach 用 */
  onThread?(id: string, prev: string | null, pid: number | undefined): void;
  /** 子を起こした（initialize の前）。guard の attach 用 */
  onSpawn?(pid: number, threadId: string | null): void;
  /** thread/resume の答えを取り込む（保留した通知を流す前に呼ぶ。例外は log して続ける） */
  onResumed?(thread: unknown, threadId: string): void | Promise<void>;
  /** turn/start の結果（ok = codex が turn を受けた） */
  onTurnStart?(ok: boolean): void;
  /** 1 回の起こし直しを始める（state は starting の後） */
  onRestart?(info: { attempt: number; sessionId: string | null }): void;
  /** session の notice（steer_failed・turn_start_failed・失敗の通知 等） */
  onNotice(level: "warn" | "error", code: string, text: string): void;
  /** 終わる時（失敗・stop）。子を止めた後、state を変える前に呼ぶ。guard の release 等 */
  onClosed?(why: "failed" | "stopped"): void;
  /** 許可の問い。undefined を返す = 取り消し。無ければ許可の問いは断る。 */
  ask?(req: CodexAskRequest): Promise<AskReply | undefined>;
  /** 問いを全部取り消す（process の終了・stop） */
  onCancelAsks?(): void;
  log?(msg: string): void;
};

export type CodexSessionOptions = {
  codexPath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  extraArgs?: string[];
  /** thread/start（resume）に足す物（model・approvalPolicy・sandbox 等） */
  thread?: Omit<ThreadStartParams, "cwd">;
  /** 書ける root に足す dir。sandbox が workspace-write の時だけ thread/start・turn/start に載せる */
  writableRoots?: readonly string[];
  workspaceWriteNetworkAccess?: boolean;
  /** 続きにする thread id（起動時） */
  resumeThreadId?: string;
  initializeTimeoutMs?: number;
  defaultTimeoutMs?: number;
  closeGraceMs?: number;
  killGraceMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: CodexAppServerDriverOptions) => CodexAppServerDriver;
  clientInfo?: { name: string; version: string };
  now?: () => number;
  /** 子の stdout の 1 行ごと（host の log 用） */
  onRawLine?: (line: string) => void;
};

/** 発言の行き先の結果。turn/start の成功 = accepted、turn 中の turn/steer の成功 = accepted + queued。 */
export type CodexSendOutcome = { ok: true } | { ok: false; message: string };
/** 発言を出した所（turn/start・turn/steer を書いた所）ですぐ返る。成否は outcome。 */
/** steered = 追加の発言（turn/steer）の時の、相手の turn の id。turn/start なら null */
export type CodexSendIssued = { queued: boolean; threadId: string; steered: string | null; outcome: Promise<CodexSendOutcome> };

export interface CodexSession {
  start(): Promise<CodexStartResult>;
  /** 発言を送れる状態か（driver が在り、thread が決まり、ready か busy） */
  canSend(): boolean;
  /** idle なら turn/start、turn 中なら turn/steer。送れなければ false */
  send(input: UserInput[]): boolean;
  /** send と同じ動きで、turn/start・turn/steer の成否を返す。送れる状態でなければ null（状態は呼んだ時に同期で変わる） */
  sendTurn(input: UserInput[]): CodexSendIssued | null;
  interrupt(): Promise<CodexControlResult>;
  setModel(model: string): Promise<CodexControlResult>;
  setPermissionMode(mode: string): Promise<CodexControlResult>;
  stop(): Promise<void>;
  readonly state: CodexSessionState;
  readonly stopping: boolean;
  readonly sessionId: string | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  readonly turnId: string | null;
}

/** 失敗の知らせに添える理由（答えの種類だけの語を、そのまま画面へ出さない） */
const failureReason = (r: { message?: string; rpcKind?: string }): string | undefined =>
  r.rpcKind === "timeout" ? "codex の答えが時間内に来ない" : r.rpcKind === "exited" ? "codex が途中で終わった" : r.message;
const withReason = (text: string, reason: string | undefined): string => (reason ? `${text}（${reason}）` : text);

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createCodexSession(o: CodexSessionOptions, hooks: CodexSessionHooks): CodexSession {
  const log = hooks.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startCodexAppServer;
  let state: CodexSessionState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeThreadId ?? null;
  let driver: CodexAppServerDriver | null = null;
  let normalizer: CodexNormalizer = createCodexNormalizer({ now, sessionId: sessionId ?? "" });
  let stopping = false;
  let restarts = 0;
  let turnId: string | null = null;
  let model: string | undefined = typeof o.thread?.model === "string" ? o.thread.model : undefined;
  let perm: { approvalPolicy: AskForApproval; sandbox: SandboxMode } | undefined;
  let askSeq = 0;
  /** spawn の error（bun は起こせなくても pid を返し、error を後から知らせる）。起動の失敗は start の結果が伝える */
  let spawnFailed = false;
  const roots = [...(o.writableRoots ?? [])];
  /** thread/start（resume）: sandbox が workspace-write（未指定は codex の既定に任せ足さない）なら config の sandbox_workspace_write.writable_roots に足す。 */
  const withWritableRoots = <P extends ThreadStartParams>(p: P): P => {
    if (!roots.length || p.sandbox !== "workspace-write") return p;
    const config = isRec(p.config) ? p.config : {};
    const sww = isRec(config.sandbox_workspace_write) ? config.sandbox_workspace_write : {};
    const prev = Array.isArray(sww.writable_roots) ? (sww.writable_roots as unknown[]).filter((x): x is string => typeof x === "string") : [];
    return { ...p, config: { ...config, sandbox_workspace_write: { ...sww, writable_roots: [...new Set([...prev, ...roots])] } } };
  };

  const setState = (next: CodexSessionState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    hooks.onState?.(next, prev);
  };

  const rememberSessionId = (id: unknown) => {
    if (typeof id !== "string" || !id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    normalizer = createCodexNormalizer({ now, sessionId: id });
    hooks.onThread?.(id, prev, driver?.pid);
  };

  const onNotification = (n: JsonRpcNotification) => {
    const p = isRec(n.params) ? n.params : {};
    if (n.method === "turn/started") {
      const t = isRec(p.turn) ? p.turn : {};
      if (typeof t.id === "string") turnId = t.id;
      if (state === "ready") setState("busy");
    }
    const out = normalizer.push({ method: n.method, params: n.params });
    if (out.length) hooks.onOutputs(out);
    if (n.method === "turn/completed") {
      turnId = null;
      if (state === "busy") setState("ready");
    }
  };

  const onServerRequest: ServerRequestHandler = async (req) => {
    if (LEGACY_APPROVAL_METHODS.has(req.method)) return { result: askReplyToCodex(req.method, undefined) };
    const ask = codexRequestToAsk(req.method, req.params);
    if (!ask || !hooks.ask) return fallbackReply(req.method, ask ? "no ask broker" : `unsupported: ${req.method}`);
    const reply = await hooks.ask({ requestId: `codex-${++askSeq}-${String(req.id)}`, method: req.method, ask, signal: req.signal });
    return { result: askReplyToCodex(req.method, reply, req.params) };
  };

  /**
   * thread/resume の答えを取り込むまでの知らせ。codex 0.174.0 は答えより先に知らせ（deprecationNotice 等）を出すので、そのまま流すと
   * 「hub が空」でなくなり、前の会話の取り込みが飛ばされる。取り込んだ後（失敗した時も）に、来た順で流す。
   */
  let held: JsonRpcNotification[] | null = null;
  const releaseHeld = (): void => {
    const list = held;
    held = null;
    for (const n of list ?? []) onNotification(n);
  };
  const launch = async (resume: string | null): Promise<CodexStartResult> => {
    held = resume ? [] : null;
    try {
      return await launchOnce(resume);
    } finally {
      releaseHeld();
    }
  };
  const launchOnce = async (resume: string | null): Promise<CodexStartResult> => {
    turnId = null;
    let spawnError: Error | null = null;
    const d = factory({
      codexPath: o.codexPath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      extraArgs: o.extraArgs,
      defaultTimeoutMs: o.defaultTimeoutMs,
      closeGraceMs: o.closeGraceMs,
      killGraceMs: o.killGraceMs,
      onNotification: (n) => {
        if (driver !== d) return;
        if (held) held.push(n);
        else onNotification(n);
      },
      onServerRequest,
      onRawLine: o.onRawLine,
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
        spawnFailed = true;
      },
      log,
    });
    driver = d;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error | null)?.message };
    hooks.onSpawn?.(d.pid, sessionId);
    const init = await d.initialize({ clientInfo: o.clientInfo ?? { name: "bantou", version: "0" } }, o.initializeTimeoutMs ? { timeoutMs: o.initializeTimeoutMs } : undefined);
    if (!init.ok && spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error).message };
    if (!init.ok) return { ok: false, reason: "initialize", message: init.error?.message ?? init.kind, phase: "initialize", rpcKind: init.kind, rpcError: init.error };
    const params = withWritableRoots({ ...(o.thread ?? {}), cwd: o.cwd });
    const t: RpcResult<{ thread?: { id?: string; turns?: unknown } }> = resume ? await d.threadResume({ ...params, threadId: resume }) : await d.threadStart(params);
    if (!t.ok) return { ok: false, reason: "initialize", message: t.error?.message ?? t.kind, phase: "thread", rpcKind: t.kind, rpcError: t.error };
    rememberSessionId(t.result.thread?.id);
    if (resume) {
      try {
        await hooks.onResumed?.(t.result.thread, sessionId ?? resume);
      } catch (e) {
        log(`codex の前の会話の取り込みに失敗: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ok: true };
  };

  const fail = async (code: string, text: string) => {
    hooks.onNotice("error", code, text);
    const d = driver;
    driver = null;
    if (d && !d.exited) await d.stop();
    hooks.onClosed?.("failed");
    setState("failed");
  };

  const onExit = async (e: CodexAppServerExit) => {
    hooks.onCancelAsks?.();
    turnId = null;
    if (stopping || state === "stopped" || state === "failed" || spawnFailed) return;
    log(`codex-session: process exited unexpectedly code=${e.code} signal=${e.signal}`);
    if (restarts >= maxRestarts || !sessionId) {
      driver = null;
      await fail("process_exited", "codex の process が止まりました");
      return;
    }
    restarts++;
    setState("starting");
    hooks.onRestart?.({ attempt: restarts, sessionId });
    const r = await launch(sessionId);
    if (stopping) return;
    if (!r.ok) {
      await fail("restart_failed", withReason("codex の起こし直しに失敗しました", failureReason(r)));
      return;
    }
    setState("ready");
  };

  /** 先に出した発言の成否（送り直しを含む）。断られた発言の送り直しの順を守る為に覚える */
  let lastOutcome: Promise<unknown> = Promise.resolve();
  const issued = (i: CodexSendIssued): CodexSendIssued => {
    lastOutcome = i.outcome.then(() => undefined, () => undefined);
    return i;
  };
  const sendTurn = (input: UserInput[]): CodexSendIssued | null => {
    const d = driver;
    const tid = sessionId;
    if (!d || !tid || (state !== "ready" && state !== "busy")) return null;
    if (state === "busy" && turnId) {
      const expected = turnId;
      const before = lastOutcome;
      const outcome = d.turnSteer({ threadId: tid, input, expectedTurnId: expected }).then(async (r): Promise<CodexSendOutcome> => {
        if (r.ok) return { ok: true };
        if (driver === d && !stopping) hooks.onNotice("warn", "steer_failed", r.error?.message ?? r.kind);
        // turn が終わった直後の追加の発言: app-server が「はっきり断った」（JSON-RPC の error の応答）時だけ、1 回だけ turn/start で送り直す。
        // 時間切れ・切断・書けなかった（届いたか分からない）時は送り直さない（二重に送らない）。断りの文は見ず、code と型だけで決める。
        if (r.kind !== "error" || r.error?.code !== RPC_INVALID_REQUEST) return { ok: false, message: r.error?.message ?? r.kind };
        await before; // 先の発言（一緒に断られて送り直している物）の後に送り直す
        if (driver !== d || stopping || (state !== "ready" && state !== "busy")) return { ok: false, message: "app-server が止まりました" };
        return startTurn(d, tid, input);
      });
      return issued({ queued: true, threadId: tid, steered: expected, outcome });
    }
    return issued({ queued: false, threadId: tid, steered: null, outcome: startTurn(d, tid, input) });
  };

  const startTurn = (d: CodexAppServerDriver, tid: string, input: UserInput[]): Promise<CodexSendOutcome> => {
    setState("busy");
    return d
      .turnStart({
        threadId: tid,
        input,
        ...(model ? { model } : {}),
        ...(perm ? { approvalPolicy: perm.approvalPolicy, sandboxPolicy: sandboxPolicyOf(perm.sandbox, roots, o.workspaceWriteNetworkAccess === true) } : {}),
      })
      .then((r): CodexSendOutcome => {
        if (driver !== d || stopping) return { ok: false, message: "app-server が止まりました" }; // 止めた為に答えが来ないのは、失敗として知らせない
        hooks.onTurnStart?.(r.ok);
        if (r.ok) {
          if (typeof r.result.turn?.id === "string" && state === "busy") turnId ??= r.result.turn.id;
          return { ok: true };
        }
        hooks.onNotice("error", "turn_start_failed", r.error?.message ?? r.kind);
        if (state === "busy") setState("ready");
        return { ok: false, message: r.error?.message ?? r.kind };
      });
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const r = await launch(o.resumeThreadId ?? null);
      if (stopping) return { ok: false, reason: "state" };
      if (!r.ok) {
        const message = failureReason(r);
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", withReason("codex の起動に失敗しました", message));
        return { ...r, message };
      }
      setState("ready");
      return { ok: true };
    },
    canSend() {
      return !!driver && !!sessionId && (state === "ready" || state === "busy");
    },
    send(input) {
      return sendTurn(input) !== null;
    },
    sendTurn,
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
      const d = driver;
      hooks.onCancelAsks?.();
      if (d && !d.exited) await d.stop();
      driver = null;
      turnId = null;
      hooks.onClosed?.("stopped");
      setState("stopped");
    },
    get state() {
      return state;
    },
    get stopping() {
      return stopping;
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
