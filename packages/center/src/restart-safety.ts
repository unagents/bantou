import type { SessionInfo } from "./sessions.js";
import { STARTUP_STALL_REASON } from "./startup-input.js";

/** 起動直後の入力の停止中に断る時の理由（resession と setSessionModel の起こし直しで共通）。 */
export const INPUT_LOCKED_SLEEP_REASON = "起動の途中なので、エージェントが動き始めてからもう一度";

/**
 * 止めて起こし直してよいかの安全確認（resession の check と setSessionModel の restart で共通）。断る理由を返す。安全なら null。
 * atStop = Stop の後の見直し（idle であるべき）。stallReason = 起動の途中で止まっている時の理由（省略時は既定の文）。
 * purpose = 断る文の向き（省略 = resession。"model" = model の入れ替えの起こし直し。R20 L-a）。
 */
export function restartBlockReason(
  s: Pick<SessionInfo, "startupStalled" | "inputLocked" | "activity" | "remote">,
  opts: { atStop?: boolean; stallReason?: () => string | undefined; purpose?: "resession" | "model" } = {},
): string | null {
  if (opts.purpose === "model") {
    // model の入れ替え: 保存は済んでいるので、次の起動から反映する
    const tail = "の間は起こし直さない。次の起動から反映する";
    if (s.startupStalled) return opts.stallReason?.() ?? STARTUP_STALL_REASON;
    if (s.inputLocked) return `起動の途中（入力の停止中）${tail}`;
    if (s.activity === "needs-input") return `利用者の入力待ち（needs-input）${tail}`;
    if (opts.atStop === true && s.activity !== "idle") return `turn が終わっていない（activity=${s.activity}）${tail}`;
    if (s.remote.running > 0) return `未完了の remote の指示が ${s.remote.running} 件ある${tail}`;
    if (s.remote.waitingReply > 0) return `worker_reply が未返答の ask / approve が ${s.remote.waitingReply} 件ある${tail}`;
    return null;
  }
  if (s.startupStalled) return opts.stallReason?.() ?? STARTUP_STALL_REASON;
  if (s.inputLocked) return INPUT_LOCKED_SLEEP_REASON;
  if (s.activity === "needs-input") return "利用者の入力待ち（needs-input）の間はリセッションしない";
  if (opts.atStop === true && s.activity !== "idle") return `turn が終わっていない（activity=${s.activity}）`;
  if (s.remote.running > 0) return `未完了の remote の指示が ${s.remote.running} 件ある。終わってから申告する`;
  if (s.remote.waitingReply > 0) return `worker_reply が未返答の ask / approve が ${s.remote.waitingReply} 件ある。返答してから申告する`;
  return null;
}
