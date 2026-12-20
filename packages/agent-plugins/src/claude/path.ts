import { join } from "node:path";
import {
  LOGIN_SHELL_TIMEOUT_MS,
  defaultExecutableResolveDeps,
  disableLoginShellDiscovery,
  findInPath,
  findViaLoginShell,
  isLoginShellDiscoveryEnabled,
  type ExecutableResolveDeps,
} from "@agent-hand/bantou-agent-runtime/executable";
type Logger = (msg: string) => void;

// 実行 file の探し方の本体は agent-runtime の `./executable`。ここは claude の名前と既知パスだけを持つ。
export { LOGIN_SHELL_TIMEOUT_MS, disableLoginShellDiscovery, findInPath, findViaLoginShell };

/** claude 実行ファイルをどこから決めたか。 */
export type ClaudeSource = "config" | "login-shell" | "fallback-path" | "PATH";

export interface ResolvedClaude {
  path: string;
  source: ClaudeSource;
}

export type ClaudeResolveDeps = ExecutableResolveDeps;

export const defaultClaudeResolveDeps = (): ClaudeResolveDeps => defaultExecutableResolveDeps();

/** login shell 経由の探索パス（home 相対と絶対）。 */
export const claudeFallbackPaths = (home: string): string[] => [
  join(home, ".local", "bin", "claude"),
  "/opt/homebrew/bin/claude",
];

/**
 * claude 実行ファイルを決める。優先順: config > login shell の `command -v claude` > 既知パス > PATH 任せの `claude`。
 * config 指定時は検証せずそのまま使う。サービスでは config > 明示 PATH のみ。
 */
export async function resolveClaude(
  configured: string | undefined,
  log: Logger,
  deps: ClaudeResolveDeps = defaultClaudeResolveDeps(),
): Promise<ResolvedClaude> {
  const done = (r: ResolvedClaude): ResolvedClaude => {
    log(`claude 実行ファイル: ${r.path} (source=${r.source})`);
    return r;
  };
  if (configured !== undefined) return done({ path: configured, source: "config" });

  if (!isLoginShellDiscoveryEnabled() || deps.allowLoginShell === false) {
    const path = await findInPath("claude", deps);
    if (path) return done({ path, source: "PATH" });
    log("警告: 明示 PATH に claude が見つからない。login shell や固定候補には探索を広げない");
    return done({ path: "claude", source: "PATH" });
  }

  const found = await findViaLoginShell("claude", deps, log);
  if (found) return done({ path: found, source: "login-shell" });

  for (const p of claudeFallbackPaths(deps.home)) {
    if (await deps.isExecutable(p)) return done({ path: p, source: "fallback-path" });
  }
  log("警告: claude が見つからない。PATH 任せの `claude` で起動する（GUI 起動では見つからない可能性がある）");
  return done({ path: "claude", source: "PATH" });
}

/** 設定に path が無い時の既定（PATH 上の名前。探す前の仮の値）。 */
export const defaultClaudeExecutable = (configured?: string): ResolvedClaude =>
  configured ? { path: configured, source: "config" } : { path: "claude", source: "PATH" };

/**
 * worker（Server）の探し方: 明示 PATH → login shell。固定候補・config は使わない（探す順は今のまま）。
 * 見つからなければ null。
 */
export async function findClaude(env: Record<string, string | undefined>): Promise<string | null> {
  const d = { ...defaultExecutableResolveDeps(), env: env as NodeJS.ProcessEnv };
  return (await findInPath("claude", d)) ?? (await findViaLoginShell("claude", d, () => undefined));
}
