/**
 * 会話の表示（docs/design/conversation-view.md 3.1・3.4.3）の画面の側の型。
 * center の packages/center/src/conversation/types.ts の ConversationEvent（13 kind）に合わせる。
 * ui は center の package を import しないので、形を写して持つ。
 */

export type ClientRef = { kind: string; id?: string; label?: string };
export type AttachmentRef = { id: string; name?: string; mimeType?: string };

export type ConversationEventHead = { seq: number; at: number; sessionId: string };

export type UserMessageBody = { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean };
export type AssistantBlockBody = {
  kind: "assistant_block";
  messageId: string;
  index: number;
  block: "text" | "thinking";
  text: string;
  thinkingTokens?: number;
  parentToolUseId?: string;
};
export type ToolCallBody = { kind: "tool_call"; toolUseId: string; name: string; input: unknown; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type ToolResultBody = { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type AskBody = { kind: "ask"; askId: string; type: "permission" | "question" | "plan"; toolName: string; input: unknown; description?: string; suggestions?: unknown };
export type AskResolvedBody = { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef };
/** toolUseId = task を起こした親の tool_use の id（task_id とは別の値。古い event には無い）。 */
export type TaskBody = { kind: "task"; taskId: string; phase: "started" | "updated" | "notification"; toolUseId?: string; summary?: string };
export type StatusBody = { kind: "status"; state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error"; permissionMode?: string; model?: string };
export type TurnEndBody = { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string };
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number };
export type DividerBody = { kind: "divider"; reason: "resession" | "wake" | "clear" | "restart" | "migrated" };
export type NoticeBody = { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string };
export type ResyncBody = { kind: "resync"; epoch: string };

export type ConversationEventBody =
  | UserMessageBody
  | AssistantBlockBody
  | ToolCallBody
  | ToolResultBody
  | AskBody
  | AskResolvedBody
  | TaskBody
  | StatusBody
  | TurnEndBody
  | ContextBody
  | DividerBody
  | NoticeBody
  | ResyncBody;

export type ConversationEvent = ConversationEventHead & ConversationEventBody;
export type ConversationEventKind = ConversationEventBody["kind"];

/** 進行中の block の文（live だけ。seq を持たない）。 */
export type PartialEvent = { kind: "partial"; sessionId: string; messageId: string; index: number; textDelta: string };

/** 頁の問い合わせの答え（画面の側の形）。 */
export type ConversationPage = {
  events: ConversationEvent[];
  oldestSeq: number | null;
  headSeq: number;
  epoch: string;
  hasOlder: boolean;
  truncatedBefore: boolean;
  partial: PartialEvent[];
};

/** subscription `conversation` が流す 1 つ（確定の event / partial / resync）。 */
export type ConversationLiveItem = ConversationEvent | PartialEvent;

/** locked: 起動直後で入力が止められている（center が返す様になった時の口。今の center は ok | not_running）。 */
export type SendMessageResult = "ok" | "not_running" | "locked";

/** answerAsk の返事（center の AskReplyInput）。decision: allow / deny / answer。remember は permission の allow だけ。 */
export type AskReply = { decision: "allow" | "deny" | "answer"; remember?: boolean; message?: string; /** question の答え: 質問の文 → 選んだ label の配列（単一選択も配列。claude の形 "a, b" への写しは center がする） */ answers?: Record<string, string[]>; updatedInput?: unknown };
/** answerAsk の結果。already_resolved なら by（誰が）と decision（何を）。 */
export type AnswerAskResult = { result: "ok" | "already_resolved" | "unknown" | "invalid"; decision?: AskResolvedBody["decision"] | null; by?: ClientRef | null; message?: string | null };
/** pendingAsks の 1 つ（center の PendingAsk = AskBody から kind を除き at を足した物）。 */
export type PendingAsk = Omit<AskBody, "kind"> & { at: number };
