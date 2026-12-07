/**
 * `codex queue` の実体（codex の子 process）。会話に知らせを入れる口（notice.ts の runQueue）。
 * - env は PATH・HOME・LANG と、home.env（CODEX_HOME）だけ。center の環境（鍵・token など）は渡さない。
 * - 時間の上限を過ぎたら SIGKILL して失敗にする。
 * - 出力（本文・URL を含みうる）は読み捨てる。log に出さない。log に出すのは終わり方だけ。
 */
import { spawn } from "node:child_process";

export const QUEUE_TIMEOUT_MS = 30_000;

export interface QueueRunnerDeps {
  /** codex 実行ファイルの path（resolveExecutable が見つけた物）。 */
  exe(): string;
  log(msg: string): void;
  timeoutMs?: number;
  /** 親の環境（test が差し替える）。 */
  env?: NodeJS.ProcessEnv;
}

export function createCodexQueueRunner(deps: QueueRunnerDeps): (args: string[], env: Record<string, string>) => Promise<{ code: number }> {
  return (args, env) =>
    new Promise((resolve) => {
      const parent = deps.env ?? process.env;
      const childEnv: NodeJS.ProcessEnv = {};
      for (const k of ["PATH", "HOME", "LANG"]) if (parent[k] !== undefined) childEnv[k] = parent[k];
      Object.assign(childEnv, env);
      let settled = false;
      const done = (code: number, how: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) deps.log(`codex queue が失敗した（${how}）`);
        resolve({ code });
      };
      let child;
      try {
        child = spawn(deps.exe(), args, { env: childEnv, stdio: ["ignore", "ignore", "ignore"] });
      } catch {
        return done(127, "起動できない");
      }
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done(124, "時間切れ");
      }, deps.timeoutMs ?? QUEUE_TIMEOUT_MS);
      timer.unref();
      child.on("error", () => done(127, "起動できない"));
      child.on("close", (code, signal) => done(code ?? 1, signal ? `signal ${signal}` : `exit ${code ?? 1}`));
    });
}
