/**
 * 一時チャット（sub）の共有の型と鍵の関数。作業 B（registry・launch）が持ち、A・C・D・E・F が使う。
 * session 名は `/^[A-Za-z0-9_-]+$/`（sessions.ts SESSION_NAME）なので `#` は使えず、`<session>#temp` はぶつからない。
 */

export const TEMP_SUFFIX = "#temp";

/** session 名 → 一時チャットの鍵。 */
export const tempKey = (session: string): string => `${session}${TEMP_SUFFIX}`;

/** 鍵が一時チャットの物か（`#temp` で終わり、前に空でない名前が在る）。 */
export const isTempKey = (key: string): boolean => key.length > TEMP_SUFFIX.length && key.endsWith(TEMP_SUFFIX) && !key.slice(0, -TEMP_SUFFIX.length).includes("#");

/** 鍵 → main の session 名。一時チャットの鍵でなければ undefined。 */
export const mainOf = (key: string): string | undefined => (isTempKey(key) ? key.slice(0, -TEMP_SUFFIX.length) : undefined);

/** 状態。closed は registry から外れた後の最終状態（open し直すと新しい物）。 */
export type TempState = "starting" | "active" | "parked" | "closing" | "closed";

/** 状態の読み取り用の写し（graphql の TempChatInfo の元）。 */
export interface TempChatInfo {
  key: string;
  session: string;
  state: TempState;
  claudeSessionId: string;
  subscribers: number;
  openedAt: number;
  /** parked の閉じる時刻（epoch ms）。parked でなければ undefined。 */
  parkedUntil?: number;
}

/** Bash などの判定の結果（作業 A の bash-policy と同じ形）。deny の reason はモデルに返る。 */
export type PolicyDecision = "allow" | "deny" | "ask";
export interface PolicyResult {
  decision: PolicyDecision;
  reason: string;
  /** 分解した各単位（先頭語を含む command の文字列）。 */
  commands: string[];
}

/** send_to_main の要求（作業 C の MCP 道具 → 作業 F の確認 card）。 */
export interface SendToMainRequest {
  /** main の session 名 */
  session: string;
  /** 一時チャットの鍵 */
  key: string;
  /** 利用者に全文を見せる文（main へ入れる本文。`[一時チャットより]` は F が足す） */
  text: string;
}
export type SendToMainResult = { ok: true; queued: boolean } | { ok: false; reason: string };

/** sub の MCP の token の役割（発行は作業 C）。 */
export type TempTokenRole = "sub";
