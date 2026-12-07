/**
 * input-lock: session が起き直した直後に、center の指示が送られてエージェントが動き始めるまで、利用者の入力を止める状態。
 * center の memory だけに持つ（保存しない。center の再起動で消える）。止める場面の配線は呼び出し側が行う（lock を呼ぶ）。
 * 解く条件のうち、ここに在る物: 時間切れ（INPUT_LOCK_TIMEOUT_MS）。他（claude の終了・error・眠り・消去・手で止めた・login が要る）は
 * supervisor が unlock を呼ぶ。付ける・解くのは冪等。解く理由は log に 1 行（指示文や入力の中身は出さない）。
 */
import type { Logger } from "./log.js";

/** 止めてから自動で解くまでの時間。 */
export const INPUT_LOCK_TIMEOUT_MS = 60_000;

/** 利用者の入力を止めている間、入力を断る時の理由の文（古い desktop は端末の error の欄にそのまま出す）。 */
export const INPUT_LOCKED_MESSAGE = "center が指示を送っています。エージェントが動き始めると入力できます";

export type InputUnlockReason =
  /** 60 秒たった。 */
  | "timeout"
  /** claude が終了した。 */
  | "exited"
  /** claude が error になった。 */
  | "error"
  /** session が眠った・手で止められた。 */
  | "stopped"
  /** session が消えた。 */
  | "removed"
  /** login が要る状態になった（login_required / keychain_locked）。 */
  | "login"
  /** フォルダの信頼の確認・参照フォルダの確認の画面が出た（利用者の返事が要る。起動の指示は返事の後に送られる）。 */
  | "trust"
  /** 呼び出し側が解いた（エージェントが動き始めた等）。 */
  | "released";

/** 時計の差し替え口（test 用）。 */
export interface InputLockTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: InputLockTimers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface InputLock {
  /** 止める（冪等。止まっている時は何もしない。60 秒の数え直しは rearm）。 */
  lock(session: string): void;
  /** 解く（冪等。止まっていなければ何もしない）。 */
  unlock(session: string, reason: InputUnlockReason): void;
  /** 止まっている時だけ、60 秒を数え直す（止まっていなければ何もしない）。 */
  rearm(session: string): void;
  isLocked(session: string): boolean;
}

export function createInputLock(opts: {
  log: Logger;
  /** 止まった・解けた時（状態が変わった時だけ）。 */
  onChange?: (session: string, locked: boolean) => void;
  /** 解けた時（理由つき。止まっていた時だけ）。startup-input が、指示が送られた（released）かを見るのに使う（他の理由で解けても、渡ったかは決まらない）。 */
  onUnlocked?: (session: string, reason: InputUnlockReason) => void;
  timeoutMs?: number;
  timers?: InputLockTimers;
}): InputLock {
  const timeoutMs = opts.timeoutMs ?? INPUT_LOCK_TIMEOUT_MS;
  const timers = opts.timers ?? realTimers;
  const locked = new Map<string, unknown>();
  const arm = (session: string): unknown => timers.set(() => unlock(session, "timeout"), timeoutMs);
  const unlock = (session: string, reason: InputUnlockReason): void => {
    if (!locked.has(session)) return;
    timers.clear(locked.get(session));
    locked.delete(session);
    opts.log(`入力の停止を解除: session=${session} reason=${reason}`);
    opts.onChange?.(session, false);
    opts.onUnlocked?.(session, reason);
  };
  return {
    lock(session) {
      if (locked.has(session)) return;
      locked.set(session, arm(session));
      opts.log(`入力を停止: session=${session}`);
      opts.onChange?.(session, true);
    },
    unlock,
    rearm(session) {
      if (!locked.has(session)) return;
      timers.clear(locked.get(session));
      locked.set(session, arm(session));
    },
    isLocked: (session) => locked.has(session),
  };
}
