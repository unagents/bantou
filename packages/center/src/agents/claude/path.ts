import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Logger } from "../../log.js";

/** claude 実行ファイルをどこから決めたか。 */
export type ClaudeSource = "config" | "login-shell" | "fallback-path" | "PATH";

export interface ResolvedClaude {
  path: string;
  source: ClaudeSource;
}

/** login shell への問い合わせの待ち上限。 */
export const LOGIN_SHELL_TIMEOUT_MS = 5000;

// 一度サービスとして起動した process では、後続の adapter / probe も login shell を使わない。
let loginShellDiscoveryEnabled = true;
export function disableLoginShellDiscovery(): void {
  loginShellDiscoveryEnabled = false;
}

export interface ClaudeResolveDeps {
  /** false の場合、明示 PATH だけで探索する（サービス用）。 */
  allowLoginShell?: boolean;
  /** コマンドを実行して stdout を返す。失敗・タイムアウトは reject。 */
  exec: (file: string, args: string[], timeoutMs: number) => Promise<string>;
  /** 実在し実行可能なファイルか。 */
  isExecutable: (path: string) => Promise<boolean>;
  env: NodeJS.ProcessEnv;
  home: string;
}

export const defaultClaudeResolveDeps = (): ClaudeResolveDeps => ({
  exec: (file, args, timeoutMs) =>
    new Promise((resolve, reject) => {
      execFile(file, args, { timeout: timeoutMs, encoding: "utf8" }, (err, stdout) =>
        err ? reject(err) : resolve(stdout),
      );
    }),
  isExecutable: async (path) => {
    try {
      if (!(await stat(path)).isFile()) return false;
      await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  env: process.env,
  home: homedir(),
  allowLoginShell: loginShellDiscoveryEnabled,
});

/** login shell 経由の探索パス（home 相対と絶対）。 */
export const claudeFallbackPaths = (home: string): string[] => [
  join(home, ".local", "bin", "claude"),
  "/opt/homebrew/bin/claude",
];

/** login shell の `command -v <name>` で絶対 path を探す（agent の実行 file の探し方の共用部品。名前だけ替えて使う）。見つからなければ null。 */
export async function findViaLoginShell(name: string, deps: ClaudeResolveDeps, log: Logger): Promise<string | null> {
  if (!loginShellDiscoveryEnabled || deps.allowLoginShell === false) return null;
  const shell = deps.env.SHELL || "/bin/sh";
  try {
    const out = await deps.exec(shell, ["-lc", `command -v ${name}`], LOGIN_SHELL_TIMEOUT_MS);
    const last = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
    if (last && isAbsolute(last) && (await deps.isExecutable(last))) return last;
    log(`login shell の解決結果が使えない: name=${name} shell=${shell} out=${JSON.stringify(last ?? "")}`);
  } catch (e) {
    log(`login shell での解決に失敗: name=${name} shell=${shell} ${e instanceof Error ? e.message : String(e)}`);
  }
  return null;
}

/** PATH（deps.env.PATH）の中から、実行できる <name> の絶対 path を探す。 */
export async function findInPath(name: string, deps: ClaudeResolveDeps): Promise<string | null> {
  for (const dir of (deps.env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, name);
    if (await deps.isExecutable(p)) return p;
  }
  return null;
}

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

  if (!loginShellDiscoveryEnabled || deps.allowLoginShell === false) {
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
