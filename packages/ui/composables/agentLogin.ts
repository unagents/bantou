import type { AgentLoginAttempt, AgentLoginAttemptState } from "../api/center";

/** The states after which the attempt does not change (polling stops). */
export const loginFinished = (s: AgentLoginAttemptState | string): boolean =>
  s === "SUCCEEDED" || s === "FAILED" || s === "CANCELLED" || s === "TIMEOUT";

/** Keep polling: an attempt that is not finished, while the panel is open. */
export const shouldPoll = (a: Pick<AgentLoginAttempt, "state"> | null, open: boolean): boolean => open && !!a && !loginFinished(a.state);

/** The polling interval: 1.5 s, longer while the page is hidden. */
export const pollInterval = (hidden: boolean): number => (hidden ? 10_000 : 1_500);

/** The state as a short line for the panel. */
export const loginStateText = (a: Pick<AgentLoginAttempt, "state" | "reason" | "loginUrl">): string => {
  switch (a.state) {
    case "STARTING":
      return "ログインを始めている…";
    case "WAITING_CODE":
      return a.loginUrl ? "URL を開いてログインし、表示されたコードを貼る" : "認証の URL を取れなかった。やり直すか、別の画面で開いた認証のコードを貼る";
    case "WAITING_DEVICE":
      return "下の URL をブラウザで開き、このコードを入力する";
    case "VERIFYING":
      return "確かめている…";
    case "SUCCEEDED":
      return "ログインできた";
    case "FAILED":
      return `ログインできなかった${a.reason ? `: ${a.reason}` : ""}`;
    case "TIMEOUT":
      return `時間切れ${a.reason ? `: ${a.reason}` : ""}`;
    case "CANCELLED":
      return `やめた${a.reason ? `: ${a.reason}` : ""}`;
    default:
      return String(a.state);
  }
};

/** The remaining time until expiresAt (ms epoch) as m:ss; 0:00 after it. */
export const remainingText = (expiresAt: number, now: number): string => {
  const s = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The menu label for a named agent's login. */
export const loginActionLabel = (login: string): string => (login === "OK" ? "ログインし直す" : "ログイン");
