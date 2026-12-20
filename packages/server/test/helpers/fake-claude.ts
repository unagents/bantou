/**
 * test の補助: 「今の runner の偽物の形」（run(ClaudeRunOptions) → ClaudeRunResult）を、契約の型の偽の claude plugin に包む。
 * 実運用と同じ 1 つの道（registry の plugin → handle）を通しながら、test は今までの書き方で run の中身を作れる。
 */
import { createRegistry, type AgentRegistry, type AgentDeps, type AgentHandle, type AgentPlugin, type RunRequest, type RunResult, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { basename, dirname } from "node:path";
import { jsonlFile } from "../../server/utils/bantou/paths";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../server/utils/bantou/config";
import { killGroup, type ClaudeRunOptions, type ClaudeRunResult } from "../../server/utils/bantou/claude";
import { createAgentHost, type AgentHost } from "../../server/utils/bantou/agents";
import type { Config } from "../../server/utils/bantou/config";
import { SERVER_ALLOWED_TOOLS, SERVER_DISALLOWED_TOOLS, STOP_GRACE_MS } from "../../server/utils/bantou/worker";

export interface FakeRunner {
  run(o: ClaudeRunOptions): Promise<ClaudeRunResult>;
}

/** 契約の RunRequest を、今の runner の偽物が読む形（ClaudeRunOptions）に直す。 */
export function toRunOptions(req: RunRequest, config: Config): ClaudeRunOptions {
  const pol = req.permissionPolicy;
  const serverAllowed = SERVER_ALLOWED_TOOLS.length;
  const allowed = pol.allowedTools ?? [];
  const cfgAllowed = config.session.allowedTools.length;
  const disallowed = pol.disallowedTools ?? [];
  return {
    claude: config.session.claude,
    sessionId: req.newSessionId ?? req.resumeRef ?? "",
    mode: req.resumeRef !== undefined ? "resume" : "new",
    prompt: req.input.text,
    cwd: req.cwd,
    permissionMode: pol.mode as ClaudeRunOptions["permissionMode"],
    allowedTools: allowed.slice(0, cfgAllowed),
    disallowedTools: disallowed.slice(0, config.session.disallowedTools.length),
    capBashSandbox: pol.sandbox ?? false,
    extraArgs: req.providerOptions?.claude?.extraArgs ?? [],
    ...(req.providerOptions?.claude?.workerArgs !== undefined ? { workerArgs: req.providerOptions.claude.workerArgs } : {}),
    model: req.modelValue ?? undefined,
    timeoutMs: req.timeoutMs ?? 0,
    logFile: jsonlFile(dirname(req.cwd), basename(req.cwd)),
    env: req.env,
    mcpConfig: JSON.stringify({ mcpServers: Object.fromEntries((req.mcpServers ?? []).map(({ name, ...def }) => [name, def])) }),
    appendSystemPrompt: req.instructions ?? "",
    jsonSchema: JSON.stringify(req.outputSchema),
    extraAllowedTools: allowed.slice(cfgAllowed),
    extraDisallowedTools: disallowed.slice(config.session.disallowedTools.length).filter((t) => SERVER_DISALLOWED_TOOLS.includes(t)),
    onSpawn: (c) => { if (c.pid !== undefined) req.hooks?.onSpawn?.({ pid: c.pid, pgid: c.pid }); },
    onLine: (l) => req.hooks?.onRawLine?.(l),
    onExit: () => req.hooks?.onExit?.(),
    };
}

function toRunResult(r: ClaudeRunResult): RunResult {
  if (r.ok) {
    if (r.structuredOutput === undefined) return { outcome: "error", providerSessionId: r.sessionId, error: { code: "output_invalid", message: "outputSchema was given but no structuredOutput" } };
    return { outcome: "ok", providerSessionId: r.sessionId, finalText: r.resultText, structuredOutput: r.structuredOutput, durationMs: r.durationMs };
  }
  return { outcome: "error", timedOut: r.timedOut, error: { code: r.sessionMissing ? "session_missing" : r.timedOut ? "timed_out" : "crashed", message: r.detail } };
}

/** runner の偽物を包んだ claude plugin。abort の signal が来たら、onSpawn で受けた子へ SIGTERM → 猶予 → SIGKILL（本物の plugin と同じ）。 */
export function fakeClaudePlugin(runner: FakeRunner, config: Config): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1, id: "claude", label: "Claude", transport: "cli",
      capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
      catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] },
    },
    create: (_deps: AgentDeps) => ({
      probe: async () => ({ available: true }),
      start(req: RunRequest, signal: AbortSignal): AgentHandle {
        const q: RuntimeEvent[] = [];
        let wake: (() => void) | undefined;
        let ended = false;
        const push = (e: RuntimeEvent): void => { q.push(e); wake?.(); wake = undefined; };
        let child: { pid?: number; kill: (s?: NodeJS.Signals | number) => boolean } | undefined;
        const opts = toRunOptions(req, config);
        const origSpawn = opts.onSpawn;
        opts.onSpawn = (c) => { child = c as never; origSpawn?.(c); };
        const origExit = opts.onExit;
        opts.onExit = () => { origExit?.(); };
        signal.addEventListener("abort", () => {
          const c = child;
          if (c === undefined) return;
          try { killGroup(c as never, "SIGTERM"); } catch { /* 終わっている */ }
          const t = setTimeout(() => { try { killGroup(c as never, "SIGKILL"); } catch { /* 終わっている */ } }, STOP_GRACE_MS);
          t.unref?.();
        }, { once: true });
        void (async () => {
          let result: RunResult;
          try { result = toRunResult(await runner.run(opts)); } catch (e) { result = { outcome: "error", error: { code: "crashed", message: e instanceof Error ? e.message : String(e) } }; }
          if (signal.aborted) result = { outcome: "cancelled" };
          origExit?.();
          ended = true;
          push({ kind: "run_end", result });
        })();
        return {
          capabilities: { interrupt: true, setModel: false as const, setPermissionMode: false as const, steer: false, images: false, contextUsage: false, resume: false },
          events: (async function* () {
            while (true) {
              const e = q.shift();
              if (e !== undefined) { yield e; if (e.kind === "run_end") return; continue; }
              if (ended) return;
              await new Promise<void>((r) => { wake = r; });
            }
          })(),
          send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "worker は発言を受けない" }), interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, close: async () => {},
        };
      },
    }),
  };
}

/** runner の偽物を claude plugin として持つ AgentHost（daemon・worker の deps.agents に渡す）。 */
const DEFAULT_CONFIG: Config = { workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" }, session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2 }, update: { ...DEFAULT_UPDATE }, extraMcp: {} };

export function hostWithRunner(runner: FakeRunner, config: Config = DEFAULT_CONFIG): AgentHost {
  return createAgentHost({ config, log: () => {}, registry: createRegistry([fakeClaudePlugin(runner, config)]) });
}

/** base の registry の claude だけを、runner の偽物を包んだ plugin に差し替えた registry（codex など他の plugin はそのまま）。 */
export function withFakeClaude(base: AgentRegistry, runner: FakeRunner, config: Config): AgentRegistry {
  const fake = createRegistry([fakeClaudePlugin(runner, config)]);
  const pick = (id: string): AgentRegistry => (id === "claude" ? fake : base);
  return {
    ids: () => base.ids(),
    manifests: () => base.ids().map((id) => pick(id).manifest(id)),
    manifest: (id) => pick(id).manifest(id),
    create: (id, deps) => pick(id).create(id, deps),
  };
}
