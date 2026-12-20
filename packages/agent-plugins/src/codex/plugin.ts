/**
 * codex の契約の plugin（worker は ./run、interactive は ./interactive）。
 * catalog の既定は固定の `codexCatalog`。model/list を足した物は `codexCatalogWithModelList` で作って `catalog` に渡す（呼ぶのは Center / Server の側）。
 */
import { extendCatalogFromModelList, type AgentDeps, type AgentInstance, type AgentPlugin, type ExtendedCatalog, type ModelCatalog, type ModelListLogger, type ProbeHost, type ProbeResult } from "@agent-hand/bantou-agent-runtime";
import { codexCatalog } from "./catalog.js";
import { startInteractive } from "./interactive.js";
import { withCodexModelList, type ModelListConnect } from "./model-list.js";
import { defaultCodexResolveDeps, resolveCodex, type CodexResolve } from "./path.js";
import { startCodexWorker } from "./run.js";

export type CodexPluginOptions = {
  /** manifest の catalog（既定: 固定の codexCatalog。null = 一覧なし） */
  catalog?: ModelCatalog | null;
  /** 実行 file の探し方（既定: resolveCodex）。test が差し替える */
  resolve?: (host: ProbeHost) => Promise<CodexResolve>;
  /** 実行 file を固定する（test では node と偽の script） */
  codexPath?: string;
  prefixArgs?: string[];
  rpcTimeoutMs?: number;
  /**
   * probe で実行時のモデルの一覧（app-server の model/list）を取って `catalog` で返すか。既定は取らない（重いので、呼ぶ側が選ぶ）。
   * 取れなくても probe は使える（catalog は固定の一覧のまま）。
   */
  modelList?: boolean | { limit?: number; maxPages?: number; timeoutMs?: number };
};

export function createCodexPlugin(opts: CodexPluginOptions = {}): AgentPlugin {
  return {
    manifest: {
      schemaVersion: 1,
      id: "codex",
      label: "Codex",
      transport: "cli",
      capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true },
      catalog: opts.catalog === undefined ? codexCatalog : opts.catalog,
    },
    create(deps: AgentDeps): AgentInstance {
      let resolvedPath: string | undefined;
      const log = (m: string) => deps.logger.debug(m);
      const probeBase = async (host: ProbeHost): Promise<ProbeResult> => {
        if (host.platform === "win32") return { available: false, code: "unsupported_platform", reason: "codex の worker は windows 未対応" };
        if (opts.codexPath && !opts.resolve) return { available: true };
        try {
          if (deps.resolveExecutable && !opts.resolve) {
            // host が実行 file の場所を決める（在れば使う。null は見つからない）
            const p = await deps.resolveExecutable("codex");
            if (!p) return { available: false, code: "executable_missing", reason: "codex が見つからない" };
            resolvedPath = p;
            return { available: true };
          }
          const r = opts.resolve
            ? await opts.resolve(host)
            : await resolveCodex(undefined, log, { ...defaultCodexResolveDeps(), env: host.env as NodeJS.ProcessEnv });
          if (!r.ok) return { available: false, code: "executable_missing", reason: r.reason };
          resolvedPath = r.path;
          return r.version ? { available: true, version: r.version } : { available: true };
        } catch (e) {
          return { available: false, code: "executable_missing", reason: e instanceof Error ? e.message : "probe が失敗した" };
        }
      };
      return {
        async probe(host): Promise<ProbeResult> {
          const r = await probeBase(host);
          if (!r.available || !opts.modelList) return r;
          const ml = opts.modelList === true ? {} : opts.modelList;
          try {
            const ext = await codexCatalogWithModelList(
              { codexPath: opts.codexPath ?? resolvedPath ?? "codex", prefixArgs: opts.prefixArgs, cwd: (host as { cwd?: string }).cwd ?? process.cwd(), env: host.env as NodeJS.ProcessEnv, rpcTimeoutMs: ml.timeoutMs ?? opts.rpcTimeoutMs },
              { fixed: opts.catalog ?? undefined, logger: deps.logger, limit: ml.limit, maxPages: ml.maxPages, timeoutMs: ml.timeoutMs },
            );
            return { ...r, catalog: ext.catalog };
          } catch {
            return r; // 一覧が取れなくても probe は使える
          }
        },
        start(request, signal) {
          const base = { codexPath: opts.codexPath ?? resolvedPath ?? "codex", prefixArgs: opts.prefixArgs, rpcTimeoutMs: opts.rpcTimeoutMs, log };
          if (request.mode === "interactive") return startInteractive({ ...base, approval: deps.approval }, request, signal);
          // probe より前の start でも、probe と同じ順（host の resolveExecutable → 既定の探し方）で解く。解く間の abort では子を起こさない
          const resolvePath = opts.codexPath || resolvedPath ? undefined : async (): Promise<string | null> => {
            try {
              if (deps.resolveExecutable && !opts.resolve) {
                resolvedPath = (await deps.resolveExecutable("codex")) ?? undefined;
                return resolvedPath ?? null;
              }
              const host = { platform: process.platform, env: request.env };
              const r = opts.resolve ? await opts.resolve(host) : await resolveCodex(undefined, log, { ...defaultCodexResolveDeps(), env: request.env as NodeJS.ProcessEnv });
              if (!r.ok) return null;
              resolvedPath = r.path;
              return r.path;
            } catch {
              return null;
            }
          };
          return startCodexWorker(request, signal, { ...base, warn: (m) => deps.logger.warn(m), resolvePath });
        },
      };
    },
  };
}

/**
 * 固定の catalog に app-server の model/list の結果を足す（1 回の接続。終わったら app-server を止める）。
 * どの失敗でも固定の一覧は残る（`extraError` に理由）。例外は出さない。呼ぶのは Center / Server の側。
 */
export async function codexCatalogWithModelList(
  connect: ModelListConnect,
  opts: { fixed?: ModelCatalog; logger?: ModelListLogger; limit?: number; maxPages?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ExtendedCatalog> {
  const fixed = opts.fixed ?? codexCatalog;
  let pageTimedOut = false;
  const r = await withCodexModelList(connect, (call) =>
    extendCatalogFromModelList(fixed, (params) => call(params).catch((e: unknown) => { if ((e as { timedOut?: boolean })?.timedOut) pageTimedOut = true; throw e; }), opts),
  );
  if (r.ok) {
    // 頁の rpc の時間切れ（driver の待ち）は runtime の側では failed になる。timeout にそろえる
    if (pageTimedOut && r.value.extraError?.code === "failed") return { ...r.value, extraError: { ...r.value.extraError, code: "timeout" } };
    return r.value;
  }
  opts.logger?.warn(`model/list: using fixed catalog only (${r.code}: ${r.message})`);
  return { catalog: fixed, extraError: { code: r.code === "method_not_found" ? "method_not_found" : r.code === "timeout" ? "timeout" : "failed", message: r.message } };
}
