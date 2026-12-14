/**
 * session の再ログイン。認証 URL をブラウザで開いてコードを得るのは利用者。pty への操作（claude: Esc → /login → Enter）は
 * エージェントの部品（agents/claude/login.ts）が持ち、ここは結果の形と入り口だけ。
 */
import type { AuthState } from "./remote-control.js";

export interface LoginStartResult {
  name: string;
  /** ブラウザで開く認証 URL。拾えなかった時は null（code は送れる。URL は session の端末に出ている）。 */
  loginUrl: string | null;
}

/** 失敗の理由の種類（文言を読まずに分けるため）。 */
export type LoginFailureKind = "invalid-code" | "save-failed" | "other";

export interface LoginCodeResult {
  name: string;
  /** 認証が通り、保存もできた。 */
  ok: boolean;
  auth: AuthState;
  /** 失敗理由（`Invalid code` / `Couldn't save your login`）。ok の時は null。 */
  error: string | null;
  /** 失敗の理由の種類。ok の時は null。 */
  reason: LoginFailureKind | null;
}

export interface LoginFlow {
  /** `/login` を始め、認証 URL が出るまで待つ。 */
  start(name: string): Promise<LoginStartResult>;
  /** 認証コードを投入し、成功か失敗が出るまで待つ。 */
  code(name: string, code: string): Promise<LoginCodeResult>;
}

export { DEFAULT_LOGIN_TIMINGS, LOGIN_CODE, type LoginTimings } from "./agents/claude/login.js";
export { createClaudeLoginFlow as createLoginFlow } from "./agents/claude/login.js";
