import { isAbsolute } from "node:path";
import type { CliArgs } from "./args.js";
import { PortInUseError } from "./port-check.js";
import { StateLockError } from "./state-lock.js";

/** 73 = port または同じ state の排他が使用中。78 = 設定・起動条件が不正。サービスの監督側は両方を恒久エラーとして扱う。 */
export const EXIT_RESOURCE_BUSY = 73;
export const EXIT_CONFIG = 78;

/** サービスモードの起動条件を満たさない。cli は 78 で終わる。 */
export class ServiceStartError extends Error {
  readonly exitCode = EXIT_CONFIG;
}

/** http かつサービスモードでない時だけ、親の死亡で自分も止まる（sidecar）。 */
export function shouldWatchParent(args: { service?: boolean; transport: string }): boolean {
  return args.transport === "http" && args.service !== true;
}

/**
 * サービスモードの拒否。state に触れる前に呼ぶ。
 * root・http 以外・HOME 無し・PATH 無しは起動しない。login shell や getpwuid には頼らない。
 */
export function assertServiceInvocation(
  args: { service?: boolean; transport: string },
  env: { uid?: number; euid?: number; path?: string; home?: string },
): void {
  if (args.service !== true) return;
  if (args.transport !== "http") {
    throw new ServiceStartError("サービスモードは --transport http だけを受け付ける（stdio は sidecar 用。親監視もしない）");
  }
  if (env.uid === 0 || env.euid === 0) {
    throw new ServiceStartError("サービスモードは root では起動できない（LaunchDaemon の User を非 root にする）");
  }
  if (!env.home || !isAbsolute(env.home)) {
    throw new ServiceStartError("サービスモードは絶対パスの HOME の明示が必要（ログインユーザーの解決はしない）");
  }
  if (explicitPath(env.path) === null) {
    throw new ServiceStartError("サービスモードは明示された PATH を使う。PATH が空・相対パスを含むので起動しない（login shell には問い合わせない）");
  }
}

/** 全要素が絶対パスの PATH だけ返す。空要素は cwd を意味するため拒否する。シェルは呼ばない。 */
export function explicitPath(path: string | undefined): string | null {
  if (path === undefined) return null;
  if (path.split(":").some((s) => !s || !isAbsolute(s))) return null;
  return path;
}

/**
 * 子プロセスが継承する PATH。
 * サービスモードは渡された PATH をそのまま使い、resolve（login shell）は呼ばない。
 */
export async function sessionPathFor(
  args: { service?: boolean },
  deps: { env: NodeJS.ProcessEnv; resolve: () => Promise<{ path: string }> },
): Promise<string> {
  if (args.service === true) {
    const path = explicitPath(deps.env.PATH);
    if (path === null) {
      throw new ServiceStartError("サービスモードは明示された PATH を使う。PATH が空・相対パスを含むので起動しない（login shell には問い合わせない）");
    }
    return path;
  }
  return (await deps.resolve()).path;
}

const CONFIG_ERROR_PREFIXES = [
  "config を読めない",
  "config が JSON として不正",
  "config が不正",
  "http transport には config の token",
  "state ディレクトリが無い",
  "state ディレクトリではない",
];

/**
 * 起動失敗の終了コード。通常モードの port 使用中（`--port` 無し）は従来どおり 0。
 * state の排他競合は全起動モードで 73。state が無い・symlink・排他未対応は全起動モードで 78。
 */
export function startupFailureExitCode(e: unknown, args: Pick<CliArgs, "service" | "port">): number {
  if (e instanceof PortInUseError) {
    if (args.service) return EXIT_RESOURCE_BUSY;
    if (args.port === undefined) return 0;
    return 1;
  }
  if (e instanceof StateLockError) return e.kind === "busy" ? EXIT_RESOURCE_BUSY : EXIT_CONFIG;
  if (e instanceof ServiceStartError) return EXIT_CONFIG;
  if (args.service && e instanceof Error && CONFIG_ERROR_PREFIXES.some((p) => e.message.startsWith(p))) return EXIT_CONFIG;
  return 1;
}
