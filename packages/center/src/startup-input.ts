/**
 * 起動の指示（claude の引数で渡す最初の指示）の「渡し終えたか」を、input-lock が解けた理由から決める部品。
 * 3 つの場面（app 再起動での復帰・スリープからの起床・リセッション）が begin で lock と結果の受け手を登録し、
 * claude を prompt つきで起動する。解けた理由で受け手（settle）が 1 回だけ呼ばれる。
 * - released: 指示が transcript に書かれた = 渡し終えた。
 * - failed: 指示が書かれる前に claude が終了した・error・止められた・消えた = 渡していない（引継ぎは残す）。
 * - unknown: 60 秒で解けた・信頼の確認・login が要る = 渡し終えたか分からない。二重に渡さない事を優先し、渡し終えた扱いで参照を外す。
 */
import type { InputLock, InputUnlockReason } from "./input-lock.js";
import type { Logger } from "./log.js";

export type StartupOutcome = "released" | "failed" | "unknown";

export interface StartupRun {
  /** claude に引数で渡す指示文。 */
  prompt: string;
  /** 結果の受け手（1 回だけ呼ぶ。投げても握る）。 */
  settle: (outcome: StartupOutcome) => void | Promise<void>;
}

export interface StartupInput {
  /** 入力を止め、結果の受け手を登録する（起動の前に呼ぶ）。 */
  begin(session: string, run: StartupRun): void;
  /** 起動できなかった（start が投げた・起動しなかった）時: 解く（受け手には failed）。 */
  abort(session: string): void;
  /** InputLock の onUnlocked へ渡す。 */
  onUnlocked(session: string, reason: InputUnlockReason): void;
  /** 指示を渡している途中か（begin から settle まで）。 */
  pending(session: string): boolean;
}

export function outcomeOf(reason: InputUnlockReason): StartupOutcome {
  switch (reason) {
    case "released":
      return "released";
    case "timeout":
    case "trust":
    case "login":
      return "unknown";
    default:
      return "failed";
  }
}

export function createStartupInput(deps: { lock: Pick<InputLock, "lock" | "unlock">; log: Logger }): StartupInput {
  const runs = new Map<string, StartupRun>();
  const settleRun = (session: string, run: StartupRun, outcome: StartupOutcome): void => {
    if (outcome === "unknown") deps.log(`起動の指示が渡せたか分からない（渡し終えた扱いにする）: session=${session}`);
    try {
      void Promise.resolve(run.settle(outcome)).catch((e: unknown) => deps.log(`起動の指示の後始末で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`));
    } catch (e) {
      deps.log(`起動の指示の後始末で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    begin(session, run) {
      const old = runs.get(session);
      if (old) settleRun(session, old, "failed");
      runs.set(session, run);
      deps.lock.lock(session);
    },
    abort(session) {
      deps.lock.unlock(session, "error");
      const run = runs.get(session);
      if (run) {
        runs.delete(session);
        settleRun(session, run, "failed");
      }
    },
    onUnlocked(session, reason) {
      const run = runs.get(session);
      if (!run) return;
      runs.delete(session);
      settleRun(session, run, outcomeOf(reason));
    },
    pending: (session) => runs.has(session),
  };
}
