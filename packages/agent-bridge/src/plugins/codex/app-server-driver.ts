/**
 * codex を `codex app-server`（stdio の JSON-RPC、1 行 1 JSON）で起こす driver（計画の単位 X1。設計 1.1 の 7、5 節）。
 * claude-stream-driver.ts（起動・行・停止）と control-channel.ts（対応づけ・timeout・相手の request）を 1 つにまとめた形。
 * - client → server の request は id（連番の数）を振り、同じ id の response を待つ。投げずに `RpcResult` で返す
 *   （ok / error（server の error）/ timeout / exited / not_sent）。process の終了で待ちは全部 exited で解く。
 * - server → client の request（許可等）は onServerRequest の handler に渡し、答えを response で必ず返す。
 *   handler が無い・投げた時: 許可の request（commandExecution・fileChange）は decline、他は JSON-RPC の error で返す（codex が無期限に待たない）。
 * - 通知は onNotification に渡す。未知の method・field も落とさずそのまま渡す。JSON でない行・形の分からない行は onUnknownLine。
 * - 止める: stdin を閉じる → 猶予 → SIGTERM → 猶予 → SIGKILL。signal は子の process group（detached）へ。
 * - stderr の本文は log に出さない（長さだけ）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { isGroupAlive, killGroup as killGroupShared, LineSplitter } from "../../runtime/process/index.ts";
import {
  SERVER_REQUEST_METHODS,
  type InitializeParams,
  type InitializeResponse,
  type JsonRpcError,
  type JsonRpcNotification,
  type RequestId,
  type ThreadResumeParams,
  type ThreadResumeResponse,
  type ThreadStartParams,
  type ThreadStartResponse,
  type TurnInterruptParams,
  type TurnInterruptResponse,
  type TurnStartParams,
  type TurnStartResponse,
  type TurnSteerParams,
  type TurnSteerResponse,
} from "./app-server-types.js";

export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000;
/** JSON-RPC の error code（handler が無い・投げた時に返す）。 */
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INTERNAL_ERROR = -32603;
/** JSON-RPC の Invalid Request。turn/steer の「走っている turn が無い・expectedTurnId が違う」の断りに使われる想定（実機の app-server では未確認。違う code なら送り直さない側に倒れる） */
export const RPC_INVALID_REQUEST = -32600;

export type CodexAppServerExit = { code: number | null; signal: NodeJS.Signals | null };

export type RpcFailureKind = "error" | "timeout" | "exited" | "not_sent";
export type RpcResult<T = unknown> =
  | { ok: true; result: T }
  | { ok: false; kind: RpcFailureKind; method: string; error?: JsonRpcError };

export type IncomingServerRequest = { id: RequestId; method: string; params: unknown; signal: AbortSignal };
/** handler の答え: result（JSON-RPC の result）か error。 */
export type ServerRequestReply = { result: unknown } | { error: JsonRpcError };
export type ServerRequestHandler = (req: IncomingServerRequest) => ServerRequestReply | Promise<ServerRequestReply>;

export interface CodexAppServerDriverOptions {
  /** codex の実行ファイル（test では node）。 */
  codexPath: string;
  cwd: string;
  /** 子の env（agents/codex/launch.ts の LaunchPlan.env と同じ形で呼び元が作る）。 */
  env: NodeJS.ProcessEnv;
  /** `app-server` の前に足す引数（test で偽の script を node に渡す等）。 */
  prefixArgs?: string[];
  /** `app-server` の後に足す引数（`-c key=value` 等）。 */
  extraArgs?: string[];
  onNotification?: (n: JsonRpcNotification) => void;
  onServerRequest?: ServerRequestHandler;
  /** 子の stdout の 1 行ごと（host の log 用の生の行）。例外は無視する */
  onRawLine?: (line: string) => void;
  onUnknownLine?: (raw: string) => void;
  onExit?: (exit: CodexAppServerExit) => void;
  onError?: (err: Error) => void;
  log?: (msg: string) => void;
  defaultTimeoutMs?: number;
  closeGraceMs?: number;
  killGraceMs?: number;
}

export interface CodexAppServerDriver {
  readonly pid: number | undefined;
  readonly exited: CodexAppServerExit | null;
  readonly pendingCount: number;
  readonly incomingCount: number;
  request<T = unknown>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<RpcResult<T>>;
  notify(method: string, params?: unknown): boolean;
  /** initialize → initialized。 */
  initialize(params: InitializeParams, opts?: { timeoutMs?: number }): Promise<RpcResult<InitializeResponse>>;
  threadStart(params: ThreadStartParams): Promise<RpcResult<ThreadStartResponse>>;
  threadResume(params: ThreadResumeParams): Promise<RpcResult<ThreadResumeResponse>>;
  turnStart(params: TurnStartParams): Promise<RpcResult<TurnStartResponse>>;
  turnSteer(params: TurnSteerParams): Promise<RpcResult<TurnSteerResponse>>;
  turnInterrupt(params: TurnInterruptParams): Promise<RpcResult<TurnInterruptResponse>>;
  stop(): Promise<CodexAppServerExit>;
}

const APPROVAL_METHODS = new Set<string>([SERVER_REQUEST_METHODS.commandExecutionApproval, SERVER_REQUEST_METHODS.fileChangeApproval]);

const LEGACY_APPROVAL_METHODS = new Set<string>(["applyPatchApproval", "execCommandApproval"]);

/** handler が無い・投げた時の答え。許可は decline、他は error。 */
export function fallbackReply(method: string, message: string): ServerRequestReply {
  if (APPROVAL_METHODS.has(method)) return { result: { decision: "decline" } };
  // 古い形（applyPatchApproval・execCommandApproval）は ReviewDecision の拒否 "denied"（X2）
  if (LEGACY_APPROVAL_METHODS.has(method)) return { result: { decision: "denied" } };
  return { error: { code: RPC_INTERNAL_ERROR, message } };
}

type Pending = { method: string; resolve: (r: RpcResult<any>) => void; timer: NodeJS.Timeout };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is RequestId => typeof v === "number" || typeof v === "string";

export function startCodexAppServer(o: CodexAppServerDriverOptions): CodexAppServerDriver {
  const log = o.log ?? (() => {});
  const args = [...(o.prefixArgs ?? []), "app-server", ...(o.extraArgs ?? [])];
  const child: ChildProcess = spawn(o.codexPath, args, {
    cwd: o.cwd,
    env: o.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  let exited: CodexAppServerExit | null = null;
  let leaderExit: CodexAppServerExit | null = null;
  let stdinOpen = true;
  let stopArmed = false;
  let nextId = 1;
  const pending = new Map<RequestId, Pending>();
  const incoming = new Map<string, AbortController>();
  const waiters: ((e: CodexAppServerExit) => void)[] = [];
  const timers: NodeJS.Timeout[] = [];

  function write(value: unknown): boolean {
    if (exited || !stdinOpen || !child.stdin || child.stdin.destroyed) return false;
    child.stdin.write(JSON.stringify(value) + "\n");
    return true;
  }

  function safe(fn: () => void, what: string) {
    try {
      fn();
    } catch (err) {
      log(`${what} が投げた: ${err instanceof Error ? err.name : "error"}`);
    }
  }

  async function answer(id: RequestId, method: string, params: unknown) {
    const key = `${typeof id}:${String(id)}`;
    const ac = new AbortController();
    incoming.set(key, ac);
    let reply: ServerRequestReply;
    if (!o.onServerRequest) reply = fallbackReply(method, "no handler");
    else {
      try {
        reply = await o.onServerRequest({ id, method, params, signal: ac.signal });
        if (!isObj(reply) || (!("result" in reply) && !("error" in reply))) reply = fallbackReply(method, "bad reply");
      } catch (err) {
        log(`server の request の handler が投げた: ${method}`);
        reply = fallbackReply(method, err instanceof Error ? err.message : "handler error");
      }
    }
    incoming.delete(key);
    if (ac.signal.aborted) return;
    write({ id, ...reply });
  }

  function handleLine(text: string) {
    const trimmed = text.trim();
    if (trimmed === "") return;
    if (o.onRawLine) safe(() => o.onRawLine!(trimmed), "raw の行の受け手");
    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      if (o.onUnknownLine) safe(() => o.onUnknownLine!(trimmed), "unknown の行の受け手");
      return;
    }
    if (!isObj(msg)) {
      if (o.onUnknownLine) safe(() => o.onUnknownLine!(trimmed), "unknown の行の受け手");
      return;
    }
    const method = typeof msg.method === "string" ? msg.method : undefined;
    if (method !== undefined && isId(msg.id)) {
      void answer(msg.id, method, msg.params);
      return;
    }
    if (method !== undefined) {
      if (o.onNotification) safe(() => o.onNotification!({ method, params: msg.params }), "通知の受け手");
      return;
    }
    if (isId(msg.id) && ("result" in msg || "error" in msg)) {
      const p = pending.get(msg.id);
      if (!p) {
        log(`待っていない response: ${String(msg.id)}`);
        return;
      }
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (isObj(msg.error)) {
        const e = msg.error;
        p.resolve({
          ok: false,
          kind: "error",
          method: p.method,
          error: { code: typeof e.code === "number" ? e.code : 0, message: typeof e.message === "string" ? e.message : "", data: e.data },
        });
      } else p.resolve({ ok: true, result: msg.result });
      return;
    }
    if (o.onUnknownLine) safe(() => o.onUnknownLine!(trimmed), "unknown の行の受け手");
  }

  const splitter = new LineSplitter();
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    for (const l of splitter.push(chunk)) handleLine(l);
  });
  child.stdout?.on("end", () => {
    for (const l of splitter.flush()) handleLine(l);
  });
  child.stderr?.on("data", (chunk: Buffer) => log(`codex の stderr: ${chunk.length} bytes`));
  child.stdin?.on("error", () => {
    stdinOpen = false;
  });
  child.on("error", (err) => {
    log(`codex を起こせない: ${err.name}`);
    o.onError?.(err);
    finish({ code: null, signal: null });
  });
  child.on("exit", (code, signal) => {
    stdinOpen = false;
    leaderExit = { code, signal };
  });
  child.on("close", (code, signal) => {
    stdinOpen = false;
    finish(leaderExit ?? { code, signal });
  });

  const groupAlive = (): boolean => isGroupAlive(child.pid);

  function finish(e: CodexAppServerExit) {
    if (exited) return;
    exited = e;
    if (!(stopArmed && groupAlive())) for (const t of timers) clearTimeout(t);
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, kind: "exited", method: p.method });
      pending.delete(id);
    }
    for (const ac of incoming.values()) ac.abort();
    incoming.clear();
    o.onExit?.(e);
    for (const w of waiters.splice(0)) w(e);
  }

  const killGroup = (sig: NodeJS.Signals): void => killGroupShared(child, sig, { skipFallback: () => exited !== null || leaderExit !== null });

  function request<T>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<RpcResult<T>> {
    if (exited) return Promise.resolve({ ok: false, kind: "exited", method });
    const id = nextId++;
    const msg = params === undefined ? { id, method } : { id, method, params };
    if (!write(msg)) return Promise.resolve({ ok: false, kind: "not_sent", method });
    return new Promise<RpcResult<T>>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, kind: "timeout", method });
      }, opts?.timeoutMs ?? o.defaultTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS);
      pending.set(id, { method, resolve, timer });
    });
  }

  return {
    get pid() {
      return child.pid;
    },
    get exited() {
      return exited;
    },
    get pendingCount() {
      return pending.size;
    },
    get incomingCount() {
      return incoming.size;
    },
    request,
    notify(method, params) {
      return write(params === undefined ? { method } : { method, params });
    },
    async initialize(params, opts) {
      const r = await request<InitializeResponse>("initialize", params, { timeoutMs: opts?.timeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS });
      if (r.ok) write({ method: "initialized" });
      return r;
    },
    threadStart: (p) => request("thread/start", p),
    threadResume: (p) => request("thread/resume", p),
    turnStart: (p) => request("turn/start", p),
    turnSteer: (p) => request("turn/steer", p),
    turnInterrupt: (p) => request("turn/interrupt", p),
    stop() {
      if (exited) {
        if (groupAlive()) killGroup("SIGTERM");
        return Promise.resolve(exited);
      }
      const p = new Promise<CodexAppServerExit>((r) => waiters.push(r));
      if (stdinOpen) {
        stdinOpen = false;
        child.stdin?.end();
      }
      if (!stopArmed) {
        stopArmed = true;
        timers.push(
          setTimeout(() => {
            killGroup("SIGTERM");
            timers.push(setTimeout(() => killGroup("SIGKILL"), o.killGraceMs ?? 3000));
          }, o.closeGraceMs ?? 5000),
        );
      }
      return p;
    },
  };
}
