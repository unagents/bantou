import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
  AgentDeps, AgentHandle, AgentInstance, AgentManifest, AgentPlugin, ProbeHost, ProbeResult, RunInput, RunRequest, RuntimeEvent, RunResult, McpServerDef,
} from "@agent-hand/bantou-agent-runtime";
import { AgentRuntimeError } from "@agent-hand/bantou-agent-runtime";
import { defaultExecutableResolveDeps, findInPath, findViaLoginShell } from "@agent-hand/bantou-agent-runtime/executable";
import { killGroup } from "@agent-hand/bantou-agent-runtime/process";
import { runClaude } from "./run.ts";
import { claudeCatalog } from "./catalog.ts";
import { startInteractive } from "./interactive.ts";
import type { ClaudeRunOptions, ClaudeRunResult } from "./worker.ts";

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
  schemaVersion: 1, id: "claude", label: "Claude Code", transport: "cli",
  capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true },
  catalog: claudeCatalog,
};

/** McpServerDef[] → `--mcp-config` の値。stdio は claude の既定の型なので type を書かない。 */
export function buildMcpConfig(defs: McpServerDef[]): string {
  const mcpServers: Record<string, unknown> = {};
  for (const d of defs) {
    mcpServers[d.name] = d.type === "stdio"
      ? { command: d.command, ...(d.args ? { args: d.args } : {}), ...(d.env ? { env: d.env } : {}) }
      : { type: d.type, url: d.url, ...(d.headers ? { headers: d.headers } : {}) };
  }
  return JSON.stringify({ mcpServers });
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
    onExit: () => hooks?.onExit?.(),
  };
}

/** ClaudeRunResult → RunResult */
export function toRunResult(r: ClaudeRunResult): RunResult {
  // RunUsage は片方だけ null でもよい（契約の最終）。両方 null の時だけ載せない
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
    : r.detail.startsWith("応答が成功として読み取れない") ? "output_invalid"
    : "provider_error";
  return {
    outcome: "error", durationMs: r.durationMs, timedOut: r.timedOut,
    ...(r.signal ? { signal: r.signal } : {}),
    ...(usage ? { usage } : {}),
    error: { code, message: r.detail },
  };
}

async function findClaude(env: Record<string, string | undefined>): Promise<string | null> {
  const d = { ...defaultExecutableResolveDeps(), env: env as NodeJS.ProcessEnv };
  return (await findInPath("claude", d)) ?? (await findViaLoginShell("claude", d, () => undefined));
}

/** 中止の時、SIGTERM の後に SIGKILL を送るまでの猶予（ms）。 */
export const WORKER_STOP_GRACE_MS = 3000;

function workerHandle(req: RunRequest, signal: AbortSignal, find: () => Promise<string | null>): AgentHandle {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let runDone = false; // 中止の後も、子が終わる（run が返る）まで events を閉じない（job は子の終わりまで枠を持つ）
  let child: ChildProcess | undefined;
  const kick = (): void => { wake?.(); wake = null; };
  const push = (e: RuntimeEvent) => { q.push(e); wake?.(); wake = null; };
  // 中止（abort・close）は SIGTERM → 猶予 → SIGKILL（今の server の止め方）。時間切れの SIGKILL は run 側（runClaude）が即座に行う
  const stop = () => {
    if (closed) return;
    closed = true;
    const c = child;
    if (c) {
      try { killGroup(c, "SIGTERM", { mode: "strict" }); } catch { /* 終わっている */ }
      const t = setTimeout(() => { try { killGroup(c, "SIGKILL", { mode: "strict" }); } catch { /* 終わっている */ } }, WORKER_STOP_GRACE_MS);
      t.unref?.();
    }
    wake?.(); wake = null;
  };
  signal.addEventListener("abort", stop, { once: true });

  void (async () => {
    try {
      const exe = await find();
      if (!exe) { runDone = true; push({ kind: "run_end", result: { outcome: "error", error: { code: "executable_missing", message: "claude の実行 file が見つからない" } } }); return; }
      if (closed) { runDone = true; kick(); return; }
      const o = toRunOptions(req, exe);
      const spawnHook = o.onSpawn;
      o.onSpawn = (c) => { child = c; spawnHook?.(c); if (closed) stop(); };
      const r = await runClaude(o);
      runDone = true;
      if (closed) { kick(); return; }
      const res = toRunResult(r);
      if (res.outcome === "ok") {
        if (res.finalText) push({ kind: "assistant_block", messageId: res.providerSessionId ?? o.sessionId, index: 0, block: "text", text: res.finalText });
        push({ kind: "turn_end", result: "success" });
      } else {
        push({ kind: "turn_end", result: "error", reason: res.error?.code });
      }
      push({ kind: "run_end", result: res });
    } catch (e) {
      runDone = true;
      push({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: e instanceof Error ? e.message : String(e) } } });
    }
  })();

  return {
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (closed && runDone) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(_i: RunInput) { throw new AgentRuntimeError("unsupported_mode", "worker run takes input only at start", "claude"); },
    async interrupt() { stop(); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported", "claude"); },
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
