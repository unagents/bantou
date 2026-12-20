/** process group への signal（node 用）。3 箇所に在った実装の差を option で残している。 */
import type { ChildProcess } from "node:child_process";
import { CONVERSATION_CLOSE_GRACE_MS, DEFAULT_CLOSE_GRACE_MS } from "../guard.ts";

export type KillTarget = Pick<ChildProcess, "pid" | "kill">;

export type KillGroupOptions = {
  /**
   * strict（server の worker 用）: pid > 1 の時だけ group に送る。ESRCH / EPERM は子 1 本への kill に落とし、それ以外の error は投げる。
   * lenient（center の対話用・既定）: pid が無い・pid <= 1 なら何もしない（0・1 で自分の group や全 process へ送らない）。group への送信が何で失敗しても子 1 本へ送り、その失敗は握る。
   */
  mode?: "strict" | "lenient";
  /** lenient: group への送信が失敗した時、子 1 本への kill をしない条件（子が既に終わっている時） */
  skipFallback?: () => boolean;
};

export function killGroup(child: KillTarget, signal: NodeJS.Signals, opts: KillGroupOptions = {}): void {
  if ((opts.mode ?? "lenient") === "strict") {
    if (child.pid !== undefined && child.pid > 1) {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "ESRCH" && code !== "EPERM") throw e;
      }
    }
    child.kill(signal);
    return;
  }
  if (child.pid === undefined || child.pid <= 1) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    if (opts.skipFallback?.()) return;
    try {
      child.kill(signal);
    } catch {
      /* 居ない */
    }
  }
}

/**
 * 子を止める段（stdin を閉じる → closeGraceMs → SIGTERM → killGraceMs → SIGKILL）を、閉じる上限（request の closeGraceMs）の中に収める。
 * 段の合計が上限を越えると、子が終わる前に包みが終端を出し、動いていた subagent・道具を閉じる event が捨てられる。
 */
export function stopStages(limitMs: number = DEFAULT_CLOSE_GRACE_MS): { closeGraceMs: number; killGraceMs: number } {
  return { closeGraceMs: Math.floor(limitMs * 0.6), killGraceMs: Math.floor(limitMs * 0.2) };
}

/** 会話の子を止める段。既定の上限（9 秒）なら 5 秒で SIGTERM、8 秒で SIGKILL（会話の管理を plugin に移す前と同じ）。上限を変えた時は、同じ割合で収める。 */
export function conversationStopStages(limitMs: number = CONVERSATION_CLOSE_GRACE_MS): { closeGraceMs: number; killGraceMs: number } {
  return { closeGraceMs: Math.floor((limitMs * 5) / 9), killGraceMs: Math.floor((limitMs * 3) / 9) };
}

/** 子の process group が残っているか（leader が先に終わっても、孫が居れば true）。 */
export function isGroupAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}
