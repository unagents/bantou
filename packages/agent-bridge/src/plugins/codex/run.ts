/**
 * codex の worker の 1 run（契約の `start(request, signal)`、mode: "worker"）。設計: docs/design/ の codex plugin の設計 1〜5。
 * app-server を起こす → initialize → thread/start か thread/resume → turn/start → 終端をちょうど 1 回 → 子（と孫）を止める。
 *
 * RunRequest → app-server:
 *   cwd → spawn の cwd・thread/start（resume）の cwd / env → 子の env（そのまま。足し引きしない）
 *   modelValue → thread・turn の model（null は渡さない。別の model にしない）/ permissionPolicy.mode → codexPermissionOf（approvalPolicy・sandbox）
 *   instructions → `-c developer_instructions` / mcpServers → `-c mcp_servers.*`（+ 秘密の env）/ shell_environment_policy.filters（対話と同じ）
 *   resumeRef → thread/resume の threadId / outputSchema → turn/start の outputSchema / input.text → turn/start の input
 *   timeoutMs → run 全体の時間切れ / closeGraceMs → 止める時の猶予
 * 許可の問い・追加の権限・利用者への質問・MCP の elicitation は断る（自動で許可しない）。turn は続ける。
 */
import { isGroupAlive, stopStages } from "../../runtime/process/index.ts";
import { AgentRuntimeError, type AgentHandle, type RunErrorCode, type RunRequest, type RunResult, type RuntimeEvent } from "../../runtime/index.ts";
import { startCodexAppServer, type CodexAppServerDriver, type IncomingServerRequest, type RpcResult, type ServerRequestReply } from "./app-server-driver.js";
import { NOTIFICATION_METHODS, SERVER_REQUEST_METHODS, type JsonRpcNotification } from "./app-server-types.js";
import { CODEX_DEFAULT_PERMISSION, codexPermissionOf } from "./launch.js";
import { SHELL_ENV_EXCLUDE_PATTERNS, toCodexMcp, type McpServerDef } from "./mcp.js";
import { createCodexNormalizer, isAuthError, isOtherThread, isOwnOnly } from "./normalize.js";
import { createOpenItems } from "./open-items.js";
import { tomlString, tomlTable } from "./toml.js";

export { isAuthError };

/** worker の run に timeoutMs が無い時の既定（Claude の worker と同じ 60 分）。対話には付けない。 */
export const WORKER_DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

export type CodexRunDeps = {
  /** codex の実行 file（test では node） */
  codexPath: string;
  /** `app-server` の前に足す引数（test の偽の script） */
  prefixArgs?: string[];
  /** request ごとの rpc の待ち上限 */
  rpcTimeoutMs?: number;
  log?: (msg: string) => void;
  /** 適用できない項目・渡せなかった MCP の server の名前を出す（値は出さない）。logger.warn */
  warn?: (msg: string) => void;
  /** 実行 file を解く（start が probe より前の時）。null = 見つからない。省略 = codexPath をそのまま使う */
  resolvePath?: () => Promise<string | null>;
};

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** `${VAR}` / `${VAR:-既定}` の展開。 */
const expandEnvRefs = (s: string, env: Record<string, string | undefined>): string =>
  s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, d?: string) => env[name] ?? d ?? "");

/** worker の server → client の request への答え。どれも許可しない。 */
export function workerServerReply(method: string): { reply: ServerRequestReply; declined: boolean } {
  switch (method) {
    case SERVER_REQUEST_METHODS.commandExecutionApproval:
    case SERVER_REQUEST_METHODS.fileChangeApproval:
      return { reply: { result: { decision: "decline" } }, declined: true }; // cancel は turn ごと止めるので使わない
    case "applyPatchApproval":
    case "execCommandApproval":
      return { reply: { result: { decision: "denied" } }, declined: true };
    case SERVER_REQUEST_METHODS.permissionsApproval:
      return { reply: { result: { permissions: {}, scope: "turn" } }, declined: true };
    case SERVER_REQUEST_METHODS.toolRequestUserInput:
      return { reply: { result: { answers: {} } }, declined: true };
    case SERVER_REQUEST_METHODS.mcpServerElicitation:
      return { reply: { result: { action: "decline", content: null } }, declined: true };
    default:
      return { reply: { error: { code: -32601, message: "not supported in worker" } }, declined: false };
  }
}

/** permissionPolicy のうち、codex の worker で適用できない項目の名前（値・道具の中身は出さない）。 */
export function ignoredPolicyItems(p: RunRequest["permissionPolicy"]): string[] {
  const out: string[] = [];
  const nonMcp = (p.allowedTools ?? []).filter((t) => !/^mcp__[^_]/.test(t) || t.slice(5).includes("__"));
  if (nonMcp.length) out.push(`allowedTools(${nonMcp.join(",")})`);
  if (p.disallowedTools?.length) out.push("disallowedTools");
  if (p.sandbox !== undefined) out.push("sandbox");
  return out;
}

/** server の承認（approve）を付けるか。allowedTools に `mcp__<server>` が在る時だけ。disallowedTools に同じ server が在れば付けない。 */
export function workerApproves(p: RunRequest["permissionPolicy"], name: string): boolean {
  const key = `mcp__${name}`;
  if (!(p.allowedTools ?? []).includes(key)) return false;
  return !(p.disallowedTools ?? []).some((t) => t === key || t.startsWith(`${key}__`));
}

/** `app-server` の後に足す `-c` の引数と、子の env に足す物。skipped = 渡せなかった server の名前と理由。 */
export function workerConfigArgs(req: RunRequest): { args: string[]; env: Record<string, string>; skipped: { name: string; reason: string }[] } {
  const args: string[] = [];
  const conf = (k: string, v: string) => args.push("-c", `${k}=${v}`);
  conf("shell_environment_policy.filters", tomlTable(SHELL_ENV_EXCLUDE_PATTERNS.map((p): [string, string] => [p, tomlString("exclude")]), true));
  if (req.instructions) conf("developer_instructions", tomlString(req.instructions));
  const extraEnv: Record<string, string> = {};
  let skipped: { name: string; reason: string }[] = [];
  if (req.mcpServers?.length) {
    const defs: Record<string, McpServerDef> = {};
    for (const s of req.mcpServers) defs[s.name] = s as unknown as McpServerDef;
    const mcp = toCodexMcp(defs, { ...req.env }, { expandEnvRefs, serverEntryName: /^[A-Za-z0-9_-]+$/, approve: (n) => workerApproves(req.permissionPolicy, n) });
    skipped = mcp.skipped;
    for (const s of mcp.servers) conf(`mcp_servers.${s.name}`, s.value);
    Object.assign(extraEnv, mcp.env);
  }
  return { args, env: extraEnv, skipped };
}

export function startCodexWorker(req: RunRequest, signal: AbortSignal, deps: CodexRunDeps): AgentHandle {
  const log = deps.log ?? (() => {});
  const queue: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (e: RuntimeEvent) => {
    queue.push(e);
    wake?.();
    wake = null;
  };
  const open = createOpenItems(push);
  const startedAt = Date.now();
  let ended = false;
  let lastPid: number | undefined;
  let driver: CodexAppServerDriver | null = null;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let declined = false;
  let lastText: string | undefined;
  let usage: RunResult["usage"];
  let lastAuthError = false;
  let lastErrorMessage: string | undefined;
  let spawnFailed = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopping: Promise<void> | null = null;
  let resolveTurn: ((n: Rec) => void) | null = null;

  const normalizer = createCodexNormalizer({ sessionId: "worker" });

  /** 子と孫を止める。何度呼んでも 1 回だけ。 */
  const stopAll = (): Promise<void> => {
    if (!driver) return Promise.resolve();
    return (stopping ??= (async () => {
      const d = driver!;
      const pid = d.pid;
      await d.stop();
      if (pid !== undefined && isGroupAlive(pid)) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          /* もう居ない */
        }
      }
    })());
  };

  async function finish(result: Omit<RunResult, "durationMs" | "providerSessionId" | "usage"> & { outcome: RunResult["outcome"] }): Promise<void> {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    await stopAll();
    open.close();
    try {
      req.hooks?.onExit?.(lastPid);
    } catch {
      /* host の hook の例外は run を壊さない */
    }
    push({
      kind: "run_end",
      result: { ...result, ...(threadId ? { providerSessionId: threadId } : {}), ...(usage ? { usage } : {}), durationMs: Date.now() - startedAt },
      ...(result.outcome !== "cancelled" ? { decidedBeforeStop: true as const } : {}),
    });
  }
  const fail = (code: RunErrorCode, message: string, extra: Partial<RunResult> = {}) => finish({ outcome: "error", error: { code, message }, ...extra });

  /** rpc の失敗 → error の code */
  function rpcFailure(r: Extract<RpcResult, { ok: false }>, what: string): Promise<void> {
    if (spawnFailed || (driver && driver.pid === undefined)) return fail("executable_missing", "codex を起こせない");
    if (r.kind === "exited") return fail("crashed", `app-server が終わった（${what}。${exitInfo ? `code=${exitInfo.code} signal=${exitInfo.signal}` : "exit 不明"}）`);
    if (r.kind === "timeout") return fail("provider_error", `${what} に app-server が応答しない`);
    if (r.kind === "not_sent") return fail("crashed", `${what} を送れない`);
    const e = r.error;
    const data = isRec(e?.data) ? e.data : undefined;
    if (isAuthError(data?.codexErrorInfo) || isAuthError(e?.data)) return fail("auth_missing", "codex の認証が無い・切れている");
    return fail("provider_error", `${what} が失敗: ${e?.message ?? "error"}`.slice(0, 500));
  }

  function onNotification(n: JsonRpcNotification) {
    const p = isRec(n.params) ? n.params : {};
    // 子の thread（subagent）の知らせは、run の結果（文・使用量・失敗の理由・終わり）に使わない。文・道具の枠は event として流す
    const other = isOtherThread(p, threadId);
    if (other && isOwnOnly(n.method)) return;
    if (!other && n.method === NOTIFICATION_METHODS.itemCompleted && isRec(p.item) && p.item.type === "agentMessage") lastText = str(p.item.text) ?? "";
    if (n.method === NOTIFICATION_METHODS.tokenUsageUpdated) {
      const u = isRec(p.tokenUsage) ? p.tokenUsage : {};
      const total = isRec(u.total) && typeof u.total.totalTokens === "number" ? u.total.totalTokens : undefined;
      const win = typeof u.modelContextWindow === "number" ? u.modelContextWindow : undefined;
      if (total !== undefined) usage = { contextTokens: total, contextWindow: win ?? null };
    }
    if (!other && n.method === NOTIFICATION_METHODS.error) {
      const err = isRec(p.error) ? p.error : {};
      if (p.willRetry !== true) {
        lastErrorMessage = str(err.message);
        if (isAuthError(err.codexErrorInfo)) lastAuthError = true;
      }
    }
    if (!ended) {
      // worker は 1 run で終わる。帯の状態（status）は流さない
      for (const o of normalizer.push(n)) if (o.type === "event" && o.event.kind !== "status") { open.track(o.event as RuntimeEvent); push(o.event as RuntimeEvent); }
    }
    if (n.method === NOTIFICATION_METHODS.turnCompleted) {
      const r = resolveTurn;
      resolveTurn = null;
      r?.(p);
    }
  }

  async function onServerRequest(r: IncomingServerRequest): Promise<ServerRequestReply> {
    const { reply, declined: d } = workerServerReply(r.method);
    if (d) declined = true;
    return reply;
  }

  async function main(): Promise<void> {
    // start の直後の abort を先に受ける（終端の後に子を起こさない・host に onSpawn を届けない）
    await Promise.resolve();
    if (ended) return;
    const cfg = workerConfigArgs(req);
    const warn = deps.warn ?? log;
    const ignored = ignoredPolicyItems(req.permissionPolicy);
    if (ignored.length) {
      const text = `codex の worker で適用できない項目: ${ignored.join(", ")}`;
      warn(text);
      push({ kind: "notice", level: "warn", code: "policy_ignored", text });
    }
    if (cfg.skipped.length) {
      const text = `MCP の server を付けなかった: ${cfg.skipped.map((k) => `${k.name}（${k.reason}）`).join(", ")}`;
      warn(text);
      push({ kind: "notice", level: "warn", code: "mcp_skipped", text });
    }
    let codexPath = deps.codexPath;
    if (deps.resolvePath) {
      const p = await deps.resolvePath();
      if (ended) return;
      if (!p) return fail("executable_missing", "codex が見つからない");
      codexPath = p;
    }
    const d = startCodexAppServer({
      codexPath,
      prefixArgs: deps.prefixArgs,
      cwd: req.cwd,
      env: { ...req.env, ...cfg.env } as NodeJS.ProcessEnv,
      extraArgs: cfg.args,
      defaultTimeoutMs: deps.rpcTimeoutMs,
      ...stopStages(req.closeGraceMs),
      onNotification,
      onServerRequest,
      onRawLine: (l) => {
        try {
          req.hooks?.onRawLine?.(l);
        } catch {
          /* host の hook の例外は run を壊さない */
        }
      },
      onError: () => {
        spawnFailed = true;
      },
      onExit: (e) => {
        exitInfo = e;
        // turn の終端が先に届いていればこちらは無視される（finish は 1 回）
        if (!ended) {
          resolveTurn?.({ __exited: true });
          resolveTurn = null;
        }
      },
      log,
    });
    driver = d;
    if (d.pid !== undefined) {
      try {
        lastPid = d.pid;
        req.hooks?.onSpawn?.({ pid: d.pid, pgid: d.pid });
      } catch {
        /* 無視 */
      }
    }
    if (ended) return stopAll(); // 終端の後に起きた子は plugin 自身が止める

    const init = await d.initialize({ clientInfo: { name: "bantou-worker", version: "0" } }, deps.rpcTimeoutMs ? { timeoutMs: deps.rpcTimeoutMs } : undefined);
    if (!init.ok) return rpcFailure(init, "initialize");
    if (ended) return;

    const perm = codexPermissionOf(req.permissionPolicy.mode);
    const threadParams = {
      cwd: req.cwd,
      approvalPolicy: perm.approvalPolicy ?? CODEX_DEFAULT_PERMISSION.approvalPolicy,
      sandbox: perm.sandbox,
      ...(req.modelValue ? { model: req.modelValue } : {}),
    };
    let thread: RpcResult<{ thread: { id: string } }>;
    if (req.resumeRef) {
      thread = await d.threadResume({ threadId: req.resumeRef, ...threadParams });
      if (!thread.ok && thread.kind === "error") {
        const data = isRec(thread.error?.data) ? thread.error.data : undefined;
        if (isAuthError(data?.codexErrorInfo) || isAuthError(thread.error?.data)) return fail("auth_missing", "codex の認証が無い・切れている");
        return fail("session_missing", "resume する thread が無い");
      }
    } else thread = await d.threadStart(threadParams);
    if (!thread.ok) return rpcFailure(thread, req.resumeRef ? "thread/resume" : "thread/start");
    threadId = thread.result.thread?.id;
    if (!threadId) return fail("provider_error", "thread の id が返らない");
    if (ended) return;

    const completed = new Promise<Rec>((res) => (resolveTurn = res));
    const turn = await d.turnStart({
      threadId,
      input: [{ type: "text", text: req.input.text, text_elements: [] }],
      ...(req.modelValue ? { model: req.modelValue } : {}),
      ...(req.outputSchema ? { outputSchema: req.outputSchema } : {}),
    });
    if (!turn.ok) return rpcFailure(turn, "turn/start");
    turnId = turn.result.turn?.id;
    const done = await completed;
    if (ended) return;
    if (done.__exited) {
      if (spawnFailed || d.pid === undefined) return fail("executable_missing", "codex を起こせない");
      const e = exitInfo as { code: number | null; signal: NodeJS.Signals | null } | null;
      return fail("crashed", `turn の途中で app-server が終わった（code=${e?.code} signal=${e?.signal}）`, e?.signal ? { signal: e.signal } : {});
    }
    const t = isRec(done.turn) ? done.turn : {};
    if (t.status === "failed") {
      const err = isRec(t.error) ? t.error : {};
      if (lastAuthError || isAuthError(err.codexErrorInfo)) return fail("auth_missing", "codex の認証が無い・切れている");
      if (declined) return fail("permission_denied", "許可の問いを断った為に完了できない");
      return fail("provider_error", (str(err.message) ?? lastErrorMessage ?? "turn が失敗した").slice(0, 500));
    }
    if (t.status === "interrupted") return fail("provider_error", "turn が中断された");
    const text = lastText ?? "";
    if (req.outputSchema) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return fail("output_invalid", "結果が JSON ではない", { finalText: text });
      }
      return finish({ outcome: "ok", finalText: text, structuredOutput: parsed });
    }
    return finish({ outcome: "ok", finalText: text });
  }

  const limitMs = req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : WORKER_DEFAULT_TIMEOUT_MS;
  timer = setTimeout(() => void fail("timed_out", `時間切れ（${limitMs}ms）`, { timedOut: true }), limitMs);
  const onAbort = () => void finish({ outcome: "cancelled" });
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  void main()
    .catch((e) => fail("crashed", e instanceof Error ? e.message : String(e)))
    .finally(() => signal.removeEventListener("abort", onAbort));

  return {
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: true },
    events: (async function* () {
      while (true) {
        const e = queue.shift();
        if (e) {
          yield e;
          if (e.kind === "run_end") return;
          continue;
        }
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send() {
      throw new AgentRuntimeError("unsupported_mode", "worker run takes input only at start");
    },
    async interrupt() {
      if (!(driver && threadId && turnId)) throw new AgentRuntimeError("not_running", "no turn to interrupt");
      await driver.turnInterrupt({ threadId, turnId });
    },
    async setModel() {
      throw new AgentRuntimeError("unsupported_operation", "setModel is not supported");
    },
    async setPermissionMode() {
      throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported");
    },
    async close() {
      await finish({ outcome: "cancelled" });
      await stopAll();
    },
  };
}
