/**
 * 部品の止め方（LaunchPlan.stop）を wrapper への指定に変える。
 * - signal（省略時）: 今の claude と同じ。wrapper が SIGTERM → 猶予 → SIGKILL を行う。
 * - close-pty: wrapper が pty を閉じて待つ（子には HUP と EOF）。端末へ何も書かない。
 *   center が落ちて wrapper の stdin が閉じた時も同じになるよう、起動の引数にも `--stop close` を足す。
 */
import type { StopStrategy } from "./types.js";

/** stop メッセージの how。signal は省略（wrapper の既定）。 */
export const wrapperStopHow = (s: StopStrategy | undefined): "close" | undefined => (s?.kind === "close-pty" ? "close" : undefined);

/** wrapper の起動の引数（`--` の前に足す）。 */
export const wrapperStopArgs = (s: StopStrategy | undefined): string[] => (s?.kind === "close-pty" ? ["--stop", "close"] : []);
