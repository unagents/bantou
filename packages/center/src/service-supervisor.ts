import { spawn, type ChildProcess } from "node:child_process";
import { EXIT_CONFIG, EXIT_RESOURCE_BUSY } from "./service-mode.js";

/** launchd の SuccessfulExit=false 用。恒久的な起動拒否は正常終了に変換し、自動再試行を止める。 */
export function supervisorExitCode(code: number | null, stopping: boolean): number {
  if (stopping || code === 0 || code === EXIT_RESOURCE_BUSY || code === EXIT_CONFIG || code === 2) return 0;
  return 1;
}

type StopSignal = "SIGTERM" | "SIGINT";
export interface SupervisorDeps {
  start: () => ChildProcess;
  onSignal: (listener: (signal: StopSignal) => void) => () => void;
  log: (message: string) => void;
}

/**
 * 子は一度だけ起動する。再試行と throttle は launchd が担当する。
 * 停止通知は自分の子だけへ転送し、close（stdio の終了を含む）まで待つ。
 * 強制停止の上限は plist の ExitTimeOut に設定する。root の拒否・環境検査は呼出元の責務。
 */
export function superviseService(deps: SupervisorDeps): Promise<number> {
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    let stopping: StopSignal | undefined;
    let settled = false;
    let childError: NodeJS.ErrnoException | undefined;
    let unsubscribe: (() => void) | undefined;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      resolve(code);
    };
    const forward = (signal: StopSignal) => {
      if (settled) return;
      stopping = signal;
      // kill() の対象は spawn した子だけ。pid file や port からの推測はしない。
      try { child?.kill(signal); } catch { /* 終了との競合。close を待つ。 */ }
    };
    unsubscribe = deps.onSignal(forward);
    try {
      child = deps.start();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      deps.log(`サービスの子を起動できない (${code ?? "unknown"})`);
      finish(stopping || code === "ENOENT" || code === "EACCES" ? 0 : 1);
      return;
    }
    child.once("error", (error: NodeJS.ErrnoException) => {
      childError = error;
      deps.log(`サービスの子でエラー (${error.code ?? "unknown"})`);
      // error は spawn 失敗以外でも発生する。ここでは終了せず、stdio を含む close まで待つ。
    });
    child.once("close", (code, signal) => {
      const result = stopping ? 0 : childError
        ? (childError.code === "ENOENT" || childError.code === "EACCES" ? 0 : 1)
        : supervisorExitCode(code, false);
      deps.log(`サービスの子が終了: code=${code ?? "-"} signal=${signal ?? "-"}; supervisor=${result}`);
      finish(result);
    });
    if (stopping) forward(stopping);
  });
}

/** シェルや PATH 探索を挟まず、呼出元が指定した実行ファイルと明示環境で起動する。 */
export function spawnServiceChild(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  return spawn(command, args, { cwd: options.cwd, env: options.env, stdio: "inherit", shell: false });
}

export function processStopSignals(listener: (signal: StopSignal) => void): () => void {
  const term = () => listener("SIGTERM");
  const int = () => listener("SIGINT");
  process.on("SIGTERM", term);
  process.on("SIGINT", int);
  return () => {
    process.off("SIGTERM", term);
    process.off("SIGINT", int);
  };
}
