// 一時チャット（サブ cap）の芯。鍵・文言・center の答えの読み。Nuxt に依らない（test できる）。設計 docs/design/temp-chat.md 2.6・2.8・2.9。
export const TEMP_FEATURE = "temp-chat-v1";
export const TEMP_SUFFIX = "#temp";
export const TEMP_NOTE = "戻ると消えます。変える操作はしません";
export const M_OPEN_TEMP = `mutation OpenTempChat($session: String!) { openTempChat(session: $session) { key state claudeSessionId } }`;
export const M_CLOSE_TEMP = `mutation CloseTempChat($session: String!) { closeTempChat(session: $session) }`;

export const Q_TEMP_CHAT = `query TempChat($session: String!) { tempChat(session: $session) { key state } }`;
export const TEMP_CLOSED_TEXT = "一時チャットは閉じられました";

export const tempKeyOf = (name: string): string => `${name}${TEMP_SUFFIX}`;
export const isTempKey = (key: string): boolean => key.endsWith(TEMP_SUFFIX);
/** 一時チャットの鍵から実名へ（鍵でなければそのまま）。upload など実名を要る所で使う。 */
export const realNameOf = (key: string): string => (isTempKey(key) ? key.slice(0, -TEMP_SUFFIX.length) : key);

/** 釦を出す条件: center が印を持ち、claude の session（agent 無し = 既定の claude）。codex は出さない。 */
export function canOpenTemp(features: readonly string[] | null | undefined, agent: string | undefined): boolean {
  return Array.isArray(features) && features.includes(TEMP_FEATURE) && (agent === undefined || agent === "claude");
}

/** 開けなかった理由を利用者の文にする（上限・codex・再ログインは center の文をそのまま出し、無ければ既定の文）。 */
export function openFailureText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  return m ? `一時チャットを開けませんでした: ${m}` : "一時チャットを開けませんでした";
}
