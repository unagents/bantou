/**
 * 部品の止め方の実行。strategy（LaunchPlan.stop）に従う。
 * - signal（省略時）: 今の claude と同じ。止める要求（wrapper の stop メッセージ = SIGTERM → 猶予 → SIGKILL）を出して待つ。
 * - close-pty: 先に部品の終了の入力（`/quit`）を端末へ書いて待つ。終わらなかった時だけ signal へ進む。
 *   （wrapper は今、子へ SIGTERM を送ってから pty を閉じる。codex は SIGTERM で裏の command が孤児で残るので、先に入力で終わらせる。）
 */
import type { StopStrategy } from "./types.js";

export interface StopIo {
  /** 端末へ書く。 */
  write(input: string): void;
  /** signal 側の止め方（claude の今の止め方と同じ経路）を始める。 */
  requestStop(): void;
  /** SIGKILL 相当（猶予を過ぎた時）。 */
  forceKill(): void;
  exited: Promise<unknown>;
  sleep(ms: number): Promise<void>;
  signalGraceMs: number;
}

/** どの段で終わったか。 */
export type StopOutcome = "quit" | "signal" | "kill" | "timeout";

export async function stopAgent(strategy: StopStrategy | undefined, io: StopIo): Promise<StopOutcome> {
  const done = async (ms: number): Promise<boolean> => Promise.race([io.exited.then(() => true), io.sleep(ms).then(() => false)]);
  if (strategy?.kind === "close-pty") {
    io.write(strategy.quitInput);
    if (await done(strategy.quitGraceMs)) return "quit";
  }
  io.requestStop();
  if (await done(io.signalGraceMs)) return "signal";
  io.forceKill();
  return (await done(5000)) ? "kill" : "timeout";
}
