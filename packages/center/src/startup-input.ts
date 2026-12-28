/**
 * 起動の指示（claude の引数で渡す最初の指示）の「渡し終えたか」の受け手を持つ部品。
 * 3 つの場面（app 再起動での復帰・スリープからの起床・リセッション）が begin で lock と結果の受け手を登録し、
 * claude を prompt つきで起動する。結果が決まると受け手（settle）が 1 回だけ呼ばれる。
 * 入力の停止が解けた事と、指示が渡った事は別: 60 秒・信頼の確認・login で解けた時、claude が終わって起こし直す時は、まだ決めない（未配達のまま待つ）。
 * 結果を決めるのは supervisor（remote-control.ts の onPromptOutcome）。
 * - released: 指示が transcript に書かれた = 渡し終えた。
 * - failed: 書かれないまま claude が動かなくなった（起動の失敗・再起動の上限・止められた・消えた）= 渡していない（引継ぎは残す）。
 * - unknown: 入力の停止が解けた後、claude が動き続けているのに 10 分書かれない = 渡し終えたか分からない。二重に渡さない事を優先し、渡し終えた扱いで参照を外す。
 */
import type { InputLock, InputUnlockReason } from "./input-lock.js";
import type { Logger } from "./log.js";

/** 起動の途中で利用者の返事を待つ画面に止まっている間、端末へ書く依頼（スリープ・リセッション・知らせ）を断る理由。 */
export const STARTUP_STALL_REASON = "起動の途中で止まっている。起動前の問いに答えるのが先（会話の表示の問いに答える）";

/** 起動から上限の時間が過ぎても準備完了も会話の始まりも無い（確認の画面は見つかっていない）間の、同じ依頼を断る理由。端末へは書かない（知らない画面に答えてしまわないため）。 */
export const STARTUP_STALL_TIMEOUT_REASON = "起動が終わったと確かめられない。会話の表示で確かめてほしい";

/** 印の付いた原因に合う断る理由（確認の画面に当たった = screen、上限の時間 = timeout）。 */
export function startupStallReason(stall: { cause?: "screen" | "timeout" } | undefined): string {
  return stall?.cause === "timeout" ? STARTUP_STALL_TIMEOUT_REASON : STARTUP_STALL_REASON;
}

export type StartupOutcome = "released" | "failed" | "unknown";

export interface StartupRun {
  /** claude に引数で渡す指示文。 */
  prompt: string;
  /** 起動の指示の準備で端末に積んだ区切りを取り除く（動いている session の種類替えが、積んだ後の失敗で巻き戻る時に呼ぶ。無ければ何もしない）。 */
  retract?: () => void;
  /** 結果の受け手（1 回だけ呼ぶ。投げても握る）。 */
  settle: (outcome: StartupOutcome) => void | Promise<void>;
  /**
   * この指示が渡す引継ぎの参照（リセッション・起床の指示だけ。SleepHandoffRef と同じ形）。migration = 指示に旧環境の後始末の文を足してある（#228。起動する側は起点を新しい配置へ替える）。
   * 起点を替える起動は、これを記録に控えて、渡る前に center が終わっても同じ引継ぎで起こし直せるようにする。
   */
  handoff?: { id: string; stored: "memory" | "file"; session?: string; fallback?: true; migration?: true };
}

export interface StartupInput {
  /** 入力を止め、結果の受け手を登録する（起動の前に呼ぶ）。 */
  begin(session: string, run: StartupRun): void;
  /** 起動できなかった（start が投げた・起動しなかった）時: 解く（受け手には failed）。 */
  abort(session: string): void;
  /** 会話の session（B12）: 指示を最初の発言で送った（最初の turn の始まり）。入力の停止を解き、受け手には released。 */
  release(session: string): void;
  /** InputLock の onUnlocked へ渡す。released（指示が書かれた）だけを結果とし、他の理由で解けても未配達のまま待つ。 */
  onUnlocked(session: string, reason: InputUnlockReason): void;
  /** 結果が決まった（supervisor の onPromptOutcome）。登録が無ければ何もしない。 */
  finish(session: string, outcome: StartupOutcome): void;
  /** 指示を渡している途中か（begin から settle まで。入力の停止が解けた後も、結果が決まるまで true）。 */
  pending(session: string): boolean;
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
  const finish = (session: string, outcome: StartupOutcome): void => {
    const run = runs.get(session);
    if (!run) return;
    runs.delete(session);
    settleRun(session, run, outcome);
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
      finish(session, "failed");
    },
    release(session) {
      deps.lock.unlock(session, "released");
      finish(session, "released");
    },
    onUnlocked(session, reason) {
      if (reason === "released") finish(session, "released");
    },
    finish,
    pending: (session) => runs.has(session),
  };
}
