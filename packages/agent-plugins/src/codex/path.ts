/** codex 実行ファイルの確かめ。探し方は agent-runtime の executable と共用（名前だけ替える）。 */
import { execFile } from "node:child_process";
import { defaultExecutableResolveDeps, findInPath, findViaLoginShell, type ExecutableResolveDeps, type Logger } from "@agent-hand/bantou-agent-runtime/executable";

export type CodexSource = "config" | "PATH" | "login-shell";

/** 動作を確かめた最小の版（codex-cli 0.174.0 で実測）。 */
export const CODEX_MIN_VERSION = "0.174.0";
export const CODEX_VERSION_TIMEOUT_MS = 5000;

export type CodexResolve =
  | { ok: true; path: string; source: CodexSource; version: string }
  | { ok: false; reason: string };

export interface CodexResolveDeps extends ExecutableResolveDeps {
  /** `<path> --version` の stdout。失敗・時間切れは reject。 */
  version: (path: string, timeoutMs: number) => Promise<string>;
}

export const defaultCodexResolveDeps = (): CodexResolveDeps => ({
  ...defaultExecutableResolveDeps(),
  version: (path, timeoutMs) =>
    new Promise((resolve, reject) => {
      execFile(path, ["--version"], { timeout: timeoutMs, encoding: "utf8" }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    }),
});

/** `codex-cli 0.174.0` から版を取る。読めなければ null。 */
export function parseCodexVersion(out: string): string | null {
  const m = /(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.-]+)?/.exec(out);
  return m ? m[0] : null;
}

/** a >= b（major.minor.patch。prerelease の接尾は無視）。 */
export function versionAtLeast(a: string, b: string): boolean {
  const n = (v: string): number[] => v.split(/[-+]/)[0].split(".").map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return true;
}

/**
 * codex を探す。順: 設定の path > PATH > login shell の PATH。見つからない・実行できない・版が読めない・古い時は理由を返す（path の値は理由に入れない）。
 * 設定の path が使えない時は、他を探さずに断る（利用者が決めた物を黙って替えない）。
 */
export async function resolveCodex(configured: string | undefined, log: Logger, deps: CodexResolveDeps = defaultCodexResolveDeps()): Promise<CodexResolve> {
  let path: string | null = null;
  let source: CodexSource = "PATH";
  if (configured !== undefined) {
    if (!(await deps.isExecutable(configured))) return { ok: false, reason: "設定の codex の path が実行できる file ではない" };
    path = configured;
    source = "config";
  } else {
    path = await findInPath("codex", deps);
    if (!path) {
      path = await findViaLoginShell("codex", deps, log);
      source = "login-shell";
    }
    if (!path) return { ok: false, reason: "codex が見つからない（許可された実行ファイル探索経路に無い）" };
  }
  let out: string;
  try {
    out = await deps.version(path, CODEX_VERSION_TIMEOUT_MS);
  } catch {
    return { ok: false, reason: "codex --version が実行できない（時間切れか、実行に失敗した）" };
  }
  const version = parseCodexVersion(out);
  if (!version) return { ok: false, reason: "codex の版を読めない" };
  if (!versionAtLeast(version, CODEX_MIN_VERSION)) return { ok: false, reason: `codex の版が古い（${version}。${CODEX_MIN_VERSION} 以上が要る）` };
  log(`codex 実行ファイル: ${path} (source=${source} version=${version})`);
  return { ok: true, path, source, version };
}
