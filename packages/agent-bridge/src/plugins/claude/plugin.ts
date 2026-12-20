import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants as fsConstants } from "node:fs";
import type {
  AgentDeps, AgentHandle, AgentInstance, AgentManifest, AgentPlugin, ProbeHost, ProbeResult, RunInput, RunRequest, RuntimeEvent, RunResult,
} from "../../runtime/index.ts";
import { AgentRuntimeError } from "../../runtime/index.ts";
import { findClaude } from "./path.js";
import { killGroup } from "../../runtime/process/index.ts";
import { runClaude } from "./run.js";
import { claudeCatalog } from "./catalog.js";
import { startInteractive } from "./interactive.js";
import { AUTH_RE } from "./errors.js";
import { buildMcpConfig } from "./mcp.js";
import type { ClaudeRunOptions, ClaudeRunResult } from "./worker.js";

/** timeoutMs を省いた run の上限（ms）。 */
export const DEFAULT_RUN_TIMEOUT_MS = 60 * 60 * 1000;

export type ClaudePluginOptions = {
  /**
   * 実行 file を探す唯一の口。優先: この option → `deps.resolveExecutable("claude")` → env の PATH → login shell。
   * test・host の差し替え用。
   */
  findExecutable?: (env: Record<string, string | undefined>) => Promise<string | null>;
};

export const claudeManifest: AgentManifest = {
  schemaVersion: 1, id: "claude", label: "Claude", transport: "cli",
  capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true },
  catalog: claudeCatalog,
};

export { buildMcpConfig };

/** PATH・指定 path から実行 file が見つかるか。見つからない時は理由（Claude の「使えるか」の判定の 1 か所。Center が呼ぶ）。 */
export function claudeExecutableProblem(path: string, searchPath: string | undefined = process.env.PATH): string | null {
  const cands = path.includes("/") ? [path] : (searchPath ?? "").split(":").filter(Boolean).map((d) => `${d}/${path}`);
  for (const c of cands) { try { accessSync(c, fsConstants.X_OK); return null; } catch { /* 次 */ } }
  return `claude の実行 file が見つからない: ${path}`;
}

/** RunRequest → 今の ClaudeRunOptions（claude と hooks 以外）。 */
export function toRunOptions(req: RunRequest, claude: string): ClaudeRunOptions {
  const resume = req.resumeRef !== undefined && req.resumeRef !== "";
  const pp = req.permissionPolicy;
  const pc = req.providerOptions?.claude;
  const hooks = req.hooks;
  return {
    claude,
    sessionId: resume ? (req.resumeRef as string) : (req.newSessionId ?? randomUUID()),
    mode: resume ? "resume" : "new",
    prompt: req.input.text,
    cwd: req.cwd,
    permissionMode: pp.mode,
    allowedTools: pp.allowedTools ?? [],
    disallowedTools: pp.disallowedTools ?? [],
    ...(pp.sandbox !== undefined ? { capBashSandbox: pp.sandbox } : {}),
    extraArgs: pc?.extraArgs ?? [],
    ...(pc?.workerArgs !== undefined ? { workerArgs: pc.workerArgs } : {}),
    ...(req.modelValue ? { model: req.modelValue } : {}),
    timeoutMs: req.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
    ...(req.closeGraceMs !== undefined ? { closeGraceMs: req.closeGraceMs } : {}),
    env: req.env,
    ...(req.mcpServers && req.mcpServers.length > 0 ? { mcpConfig: buildMcpConfig(req.mcpServers) } : {}),
    ...(req.instructions ? { appendSystemPrompt: req.instructions } : {}),
    ...(req.outputSchema ? { jsonSchema: JSON.stringify(req.outputSchema) } : {}),
    onSpawn: (c: ChildProcess) => { if (c.pid !== undefined) hooks?.onSpawn?.({ pid: c.pid, pgid: c.pid }); },
    onLine: (l: string) => hooks?.onRawLine?.(l),
    onExit: (pid) => hooks?.onExit?.(pid),
  };
}

/** ClaudeRunResult → RunResult */
export function toRunResult(r: ClaudeRunResult): RunResult {
  const usage = r.usage && (r.usage.contextTokens !== null || r.usage.contextWindow !== null)
    ? { contextTokens: r.usage.contextTokens, contextWindow: r.usage.contextWindow } : undefined;
  if (r.ok) {
    return {
      outcome: "ok", providerSessionId: r.sessionId, finalText: r.resultText,
      ...(r.structuredOutput !== undefined ? { structuredOutput: r.structuredOutput } : {}),
      ...(usage ? { usage } : {}), durationMs: r.durationMs,
    };
  }
  const code = r.timedOut ? "timed_out"
    : r.sessionMissing ? "session_missing"
    : r.detail.startsWith("claude を起動できない") ? "executable_missing"
    : r.signal ? "crashed"
    : AUTH_RE.test(r.detail) || (r.errorText !== undefined && AUTH_RE.test(r.errorText)) ? "auth_missing"
    : r.errorText !== undefined ? "provider_error"
    : r.detail.startsWith("応答が成功として読み取れない") ? "output_invalid"
    : "provider_error";
  return {
    outcome: "error", durationMs: r.durationMs, timedOut: r.timedOut,
    ...(r.signal ? { signal: r.signal } : {}),
    ...(usage ? { usage } : {}),
    error: { code, message: r.detail },
  };
}

/** 中止の時、SIGTERM の後に SIGKILL を送るまでの猶予（ms）。 */
export const WORKER_STOP_GRACE_MS = 3000;

function workerHandle(req: RunRequest, signal: AbortSignal, find: () => Promise<string | null>): AgentHandle {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let child: ChildProcess | undefined;
  let ended = false;
  const push = (e: RuntimeEvent) => {
    if (ended) return;
    if (e.kind === "run_end") ended = true;
    q.push(e); wake?.(); wake = null;
  };
  /** result の行で決まった結果（子はまだ終わっていない）。次の turn が始まれば null に戻る */
  let decided: ClaudeRunResult | null = null;
  /** 結果を event と終端にする。beforeStop = 止められる前に決まっていた（包みが cancelled に替えない） */
  const pushResult = (r: ClaudeRunResult, sessionId: string, beforeStop = false) => {
    const res = toRunResult(r);
    if (res.outcome === "ok") {
      if (res.finalText) push({ kind: "assistant_block", messageId: res.providerSessionId ?? sessionId, index: 0, block: "text", text: res.finalText });
      push({ kind: "turn_end", result: "success" });
    } else {
      push({ kind: "turn_end", result: "error", reason: res.error?.code });
    }
    push({ kind: "run_end", result: res, ...(beforeStop ? { decidedBeforeStop: true as const } : {}) });
  };
  let sessionId = "";
  /** 終端 run_end は ended で 1 回に絞る（abort・close・時間切れ・自然の終わりが競り合っても 1 回）。 */
  const stop = () => {
    closed = true;
    // 中止（abort・close）は SIGTERM → 猶予 → SIGKILL（server が今まで行っていた止め方。応じる子は即終わる）
    const c = child;
    if (c) {
      try { killGroup(c, "SIGTERM", { mode: "strict" }); } catch { /* 終わっている */ }
      const t = setTimeout(() => { try { killGroup(c, "SIGKILL", { mode: "strict" }); } catch { /* 終わっている */ } }, WORKER_STOP_GRACE_MS);
      t.unref?.();
    }
    if (decided) pushResult(decided, sessionId, true);
    else push({ kind: "run_end", result: { outcome: "cancelled" } });
    wake?.(); wake = null;
  };
  signal.addEventListener("abort", stop, { once: true });

  void (async () => {
    try {
      const exe = await find();
      if (!exe) { push({ kind: "run_end", result: { outcome: "error", error: { code: "executable_missing", message: "claude の実行 file が見つからない" } } }); return; }
      if (closed) return;
      const o = toRunOptions(req, exe);
      sessionId = o.sessionId;
      o.onDecided = (r) => { decided = r; };
      const spawnHook = o.onSpawn;
      o.onSpawn = (c) => { child = c; spawnHook?.(c); if (closed) stop(); };
      const r = await runClaude(o);
      if (closed) return;
      pushResult(r, o.sessionId);
    } catch (e) {
      push({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: e instanceof Error ? e.message : String(e) } } });
    }
  })();

  return {
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(_i: RunInput) { throw new AgentRuntimeError("unsupported_mode", "worker run takes input only at start", "claude"); },
    async interrupt() { stop(); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported", "claude"); },
    async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported", "claude"); },
    async close() { stop(); },
  };
}

export function createClaudePlugin(opts: ClaudePluginOptions = {}): AgentPlugin {
  return {
    manifest: claudeManifest,
    create(deps: AgentDeps): AgentInstance {
      const find = opts.findExecutable
        ?? (deps.resolveExecutable ? async () => deps.resolveExecutable!("claude") : findClaude);
      return {
        async probe(host: ProbeHost): Promise<ProbeResult> {
          const exe = await find(host.env);
          if (!exe) return { available: false, code: "executable_missing", reason: "claude の実行 file が見つからない" };
          try {
            const p = await deps.cli.launch(exe, ["--version"], { cwd: host.env.HOME ?? "/" });
            let out = "";
            for await (const c of p.stdout) out += c;
            await p.exited;
            const version = out.trim().split(/\s+/)[0];
            return { available: true, ...(version ? { version } : {}) };
          } catch (e) {
            return { available: false, code: "crashed", reason: e instanceof Error ? e.message : String(e) };
          }
        },
        start(request: RunRequest, signal: AbortSignal): AgentHandle {
          if (request.mode === "interactive") {
            return startInteractive({ ...deps, resolveClaude: () => find(request.env) }, request, signal);
          }
          return workerHandle(request, signal, () => find(request.env));
        },
      };
    },
  };
}
