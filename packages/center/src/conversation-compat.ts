/** 古い client・古い center との互換（docs/design/conversation-view.md 3.3、C3）。 */

/** center が持つ機能の印。新しい client はここに conversation-v1 が無ければ古い center として扱う（UI8）。 */
export const PROTOCOL_FEATURES: readonly string[] = ["conversation-v1", "temp-chat-v1"];

/** 古い client が会話の session を端末として購読した時に流す 1 行（ANSI 無し）。 */
export const CONVERSATION_VIEW_NOTICE = "この session は新しい表示です。bantou の desktop / web を更新してください。";

/** 会話の session の端末の入力・大きさの変更を断る理由。 */
export const CONVERSATION_INPUT_REFUSED = "会話の表示の session（端末の入力は受けない。sendMessage を使う）";
