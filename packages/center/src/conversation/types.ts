/**
 * 会話の表示（docs/design/conversation-view.md）の型。計画の単位 B1。
 *
 * 2 つの層:
 *   1. `ConversationEvent` = center が client に配る会話の event（設計 3.1【決定】）。buffer（3.4.5）に入るのは確定の物だけ。
 *      進行中の文 `PartialEvent` は live だけで buffer に入れない。
 *   2. `StreamLine` = claude の `--output-format stream-json` が stdout に書く 1 行（JSON）。
 *      claude の版の上げで形が変わり得る（設計 1 の 18）ので緩く持つ。知らない type・subtype の行も落とさず
 *      `UnknownStreamLine` として持てる（normalize は `notice` で素通しする。設計 2.1）。
 *
 * ここは型だけ。実行時の値は小さな見分けの関数（`classifyStreamLine` 等）だけを置く。
 */

/** 全 event に共通の頭。`seq` は session ごと・center の起動ごとに 1 から（設計 3.1、S5）。 */
export type ConversationEventHead = {
  seq: number;
  /** 起きた時刻（epoch ms） */
  at: number;
  /** claude の session_id */
  sessionId: string;
};

/** 文が空の発言（画像だけ）を、表示・記録の側で出す時の文。event の text 自体は空のまま。 */
export const IMAGE_ONLY_TEXT = "（画像）";
export function userMessageDisplayText(text: string): string {
  return text.trim() === "" ? IMAGE_ONLY_TEXT : text;
}

// event の語彙（ClientRef・AttachmentRef・各 Body・ConversationEventBody・CONVERSATION_EVENT_KINDS）の正本は agent-bridge の runtime。
// 解説の注釈もそこにある。center の中の import path を変えない為にここから再 export する。
import type { AttachmentRef, ClientRef, ConversationEventBody, ConversationEventKind } from "@agent-hand/bantou-agent-bridge/runtime/events";
export { CONVERSATION_EVENT_KINDS } from "@agent-hand/bantou-agent-bridge/runtime/events";
export type {
  AskBody, AskResolvedBody, AssistantBlockBody, AttachmentRef, ClientRef, ContextBody, ConversationEventBody, ConversationEventKind,
  DividerBody, NoticeBody, ResyncBody, StatusBody, TaskBody, ToolCallBody, ToolResultBody, TurnEndBody, UserMessageBody,
} from "@agent-hand/bantou-agent-bridge/runtime/events";

/** center が buffer に入れ、client に配る会話の event（設計 3.1）。 */
export type ConversationEvent = ConversationEventHead & ConversationEventBody;


/** kind から event の型を引く。 */
export type ConversationEventOf<K extends ConversationEventKind> = ConversationEventHead & Extract<ConversationEventBody, { kind: K }>;

// PartialEvent の正本は plugin（normalize の出力の型）。
import type { PartialEvent } from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-types";
export type { PartialEvent };

/** center の起動ごとの印（起動の時刻 + 乱数の短い文字列）。頁と resync に付ける（S5）。 */
export type ConversationEpoch = string;

/** 頁の問い合わせの答え（設計 3.2 の ConversationPage の center の側の形）。 */
export type ConversationPage = {
  /** 古い → 新しい の順 */
  events: ConversationEvent[];
  /** この頁の一番古い seq。events が空なら null */
  oldestSeq: number | null;
  /** 問い合わせた時点の最新の seq。buffer が空なら 0 */
  headSeq: number;
  epoch: ConversationEpoch;
  hasOlder: boolean;
  truncatedBefore: boolean;
  /** 進行中の block の今の姿（latest の頁だけ） */
  partial: PartialEvent[];
};

// claude の stream-json の行の型と見分けの正本は plugin。
export * from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-types";
