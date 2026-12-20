/** codex の契約の plugin。manifest の catalog は呼ぶ側が渡す（固定の物。値をここに写さない）。 */
import { AgentRuntimeError, type AgentDeps, type AgentInstance, type AgentPlugin, type ModelCatalog, type ProbeHost, type ProbeResult } from "@agent-hand/bantou-agent-runtime";
import { defaultCodexResolveDeps, resolveCodex, type CodexResolve } from "./path.js";
import { startCodexWorker } from "./run.js";

export type CodexPluginOptions = {
  catalog: ModelCatalog;
  /** 実行 file の探し方（既定: resolveCodex）。test が差し替える */
  resolve?: (host: ProbeHost) => Promise<CodexResolve>;
  /** 実行 file を固定する（test では node と偽の script） */
  codexPath?: string;
  prefixArgs?: string[];
  rpcTimeoutMs?: number;
};

export function createCodexPlugin(opts: CodexPluginOptions): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1,
      id: "codex",
      label: "Codex",
      transport: "cli",
      capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: false, usage: true },
      catalog: opts.catalog,
    },
    create(deps: AgentDeps): AgentInstance {
      let resolvedPath: string | undefined;
      const log = (m: string) => deps.logger.debug(m);
      return {
        async probe(host): Promise<ProbeResult> {
          if (host.platform === "win32") return { available: false, code: "unsupported_platform", reason: "codex の worker は windows 未対応" };
          if (opts.codexPath && !opts.resolve) return { available: true };
          let r: CodexResolve;
          try {
            r = opts.resolve
              ? await opts.resolve(host)
              : await resolveCodex(undefined, log, { ...defaultCodexResolveDeps(), env: host.env as NodeJS.ProcessEnv });
          } catch (e) {
            return { available: false, code: "executable_missing", reason: e instanceof Error ? e.message : "probe が失敗した" };
          }
          if (!r.ok) return { available: false, code: "executable_missing", reason: r.reason };
          resolvedPath = r.path;
          return { available: true, version: r.version };
        },
        start(request, signal) {
          if (request.mode === "interactive") {
            // 対話は次の回（./interactive の startInteractive）。まだ無い
            throw new AgentRuntimeError("unsupported_mode", "codex interactive is not implemented yet", "codex");
          }
          return startCodexWorker(request, signal, {
            codexPath: opts.codexPath ?? resolvedPath ?? "codex",
            prefixArgs: opts.prefixArgs,
            rpcTimeoutMs: opts.rpcTimeoutMs,
            log,
          });
        },
      };
    },
  };
}
