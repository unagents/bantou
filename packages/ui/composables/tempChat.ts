// 一時チャット（サブ cap）の芯。鍵・文言・center の答えの読み。Nuxt に依らない（test できる）。設計 docs/design/temp-chat.md 2.6・2.8・2.9。
export const TEMP_FEATURE = "temp-chat-v1";
export const TEMP_SUFFIX = "#temp";
export const M_OPEN_TEMP = `mutation OpenTempChat($session: String!) { openTempChat(session: $session) { key state claudeSessionId } }`;
export const M_CLOSE_TEMP = `mutation CloseTempChat($session: String!) { closeTempChat(session: $session) }`;

export const Q_TEMP_CHAT = `query TempChat($session: String!) { tempChat(session: $session) { key state } }`;
export const TEMP_CLOSED_TEXT = "一時チャットは閉じられました";

export const tempKeyOf = (name: string): string => `${name}${TEMP_SUFFIX}`;
export const isTempKey = (key: string): boolean => key.endsWith(TEMP_SUFFIX);
/** 一時チャットの鍵から実名へ（鍵でなければそのまま）。upload など実名を要る所で使う。 */
export const realNameOf = (key: string): string => (isTempKey(key) ? key.slice(0, -TEMP_SUFFIX.length) : key);

/**
 * 釦を出す条件: center が印を持ち、その session の agent が一時チャットを使える（capabilities.tempChat）。
 * tempChat を返さない center（古い版）では今までどおり claude の session だけ（agent 無し = 既定の claude）。
 */
export function canOpenTemp(features: readonly string[] | null | undefined, agent: string | undefined, tempChat?: boolean | null): boolean {
  if (!Array.isArray(features) || !features.includes(TEMP_FEATURE)) return false;
  if (typeof tempChat === "boolean") return tempChat;
  return agent === undefined || agent === "claude";
}

/** 開けなかった理由を利用者の文にする（上限・codex・再ログインは center の文をそのまま出し、無ければ既定の文）。 */
export function openFailureText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  return m ? `一時チャットを開けませんでした: ${m}` : "一時チャットを開けませんでした";
}

/** 開けなかった理由（center の文だけ）。無ければ空。 */
export function openFailureReason(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "");
}
/**
 * 「もう一度開く」に意味が在るか。center の error に code・reason が在ればそれで決める
 * （temp_chat_refused = 上限・codex・止まっている session など center が断った物、temp_chat_unavailable = 一時チャットの無い center、
 * temp_chat_start_failed = 起動の失敗・時間切れ（開き直す意味が在る）、
 * BAD_USER_INPUT・NOT_FOUND・FORBIDDEN = 待っても同じ）。無ければ今の文の形で決める。
 */
export function openRetryable(reason: string, e?: unknown): boolean {
  const x = (e ?? {}) as { code?: unknown; reason?: unknown };
  if (typeof x.reason === "string" && x.reason) return !["temp_chat_refused", "temp_chat_unavailable"].includes(x.reason);
  if (typeof x.code === "string" && ["BAD_USER_INPUT", "NOT_FOUND", "FORBIDDEN"].includes(x.code)) return false;
  return !/上限|codex|止まっ|止まる|停止|stopped|limit/i.test(reason);
}
export const OPEN_SLOW_SEC = 5;
export const OPEN_VERY_SLOW_SEC = 20;
