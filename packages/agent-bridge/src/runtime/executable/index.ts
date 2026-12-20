import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

/** agent の実行 file の探し方の共用部品（claude・codex が使う。名前だけ引数）。 */
export type Logger = (msg: string) => void;

/** login shell への問い合わせの待ち上限。 */
export const LOGIN_SHELL_TIMEOUT_MS = 5000;

// 一度サービスとして起動した process では、後続の adapter / probe も login shell を使わない。
let loginShellDiscoveryEnabled = true;
export function disableLoginShellDiscovery(): void {
  loginShellDiscoveryEnabled = false;
}
export function isLoginShellDiscoveryEnabled(): boolean {
  return loginShellDiscoveryEnabled;
}

export interface ExecutableResolveDeps {
  /** false の場合、明示 PATH だけで探索する（サービス用）。 */
  allowLoginShell?: boolean;
  /** コマンドを実行して stdout を返す。失敗・タイムアウトは reject。 */
  exec: (file: string, args: string[], timeoutMs: number) => Promise<string>;
  /** 実在し実行可能なファイルか。 */
  isExecutable: (path: string) => Promise<boolean>;
  env: NodeJS.ProcessEnv;
  home: string;
}

export const defaultExecutableResolveDeps = (): ExecutableResolveDeps => ({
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

/** login shell の `command -v <name>` で絶対 path を探す。見つからなければ null。 */
export async function findViaLoginShell(name: string, deps: ExecutableResolveDeps, log: Logger): Promise<string | null> {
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
export async function findInPath(name: string, deps: ExecutableResolveDeps): Promise<string | null> {
  for (const dir of (deps.env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, name);
    if (await deps.isExecutable(p)) return p;
  }
  return null;
}
