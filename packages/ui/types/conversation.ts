/**
 * 会話の表示（docs/design/conversation-view.md 3.1・3.4.3）の画面の側の型。
 * center の packages/center/src/conversation/types.ts の ConversationEvent（13 kind）に合わせる。
 * ui は center の package を import しないので、形を写して持つ。
 */

export type ClientRef = { kind: string; id?: string; label?: string };
export type AttachmentRef = { id: string; name?: string; mimeType?: string };

export type ConversationEventHead = { seq: number; at: number; sessionId: string };

export type UserMessageBody = { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean; /** 再起動で claude に届かなかった発言（起こし直しの履歴にだけ付く） */ undelivered?: boolean };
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
/**
 * outcome は道具が失敗した訳でない時だけ付く: denied = 許可されなかった、interrupted = 利用者の中断・再起動で止まった（どちらも isError は true のまま。本当の失敗・成功では付かない）。
 * backgrounded は「background で起動した」知らせの結果（作業はまだ続く）。終わりは同じ toolUseId の task の phase "notification"。
 */
export type ToolResultBody = { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; outcome?: "denied" | "interrupted"; backgrounded?: true; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type AskBody = { kind: "ask"; askId: string; type: "permission" | "question" | "plan"; toolName: string; input: unknown; description?: string; /** なぜ聞くか（center の判定。一時チャットの許可。無ければ null / 無し） */ reason?: string | null; suggestions?: unknown };
export type AskResolvedBody = { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef; /** 一時チャットの「main へ送る」だけ。足した項目（古い center には無い） */ queued?: boolean; resolution?: SendToMainResolution };
export type SendToMainResolution = "sent" | "declined" | "cancelled" | "expired" | "closed" | "failed";
/** toolUseId = task を起こした親の tool_use の id（task_id とは別の値。古い event には無い）。 */
export type TaskBody = {
  kind: "task";
  taskId: string;
  phase: "started" | "updated" | "notification";
  toolUseId?: string;
  summary?: string;
  /** claude の task_type（"local_agent" = subagent、"local_bash" = shell 等）。古い claude には無い */
  taskType?: string;
  /** false = 前景（本体の turn が待っている）、true = background。updated の true は途中で background に移った印。古い claude には無い */
  backgrounded?: boolean;
  /** 終わり方（phase "notification" だけ）。claude の status のまま: "completed" / "failed"（0 以外の終了）/ "stopped"（中断・停止） */
  taskStatus?: string;
  /** subagent の中で起きた task */
  ownedBySubagent?: true;
};
export type StatusBody = { kind: "status"; state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error"; permissionMode?: string; model?: string };
export type TurnEndBody = { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string };
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number };
export type DividerBody = { kind: "divider"; reason: "resession" | "wake" | "clear" | "compact" | "restart" | "migrated" };
export type NoticeBody = { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string; /** permission_check_status だけ: 判定中の道具の id と、subagent の中なら agent の id（古い event には無い） */ toolUseId?: string; agentId?: string };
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
export type PartialEvent = { kind: "partial"; sessionId: string; messageId: string; index: number; textDelta: string; /** 思考の途中（文は空。「考え中」を出す）。古い center には無い。 */ thinking?: boolean };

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
export type AnswerAskResult = { result: "ok" | "already_resolved" | "unknown" | "invalid"; decision?: AskResolvedBody["decision"] | null; by?: ClientRef | null; message?: string | null; queued?: boolean | null; resolution?: SendToMainResolution | null };
/** pendingAsks の 1 つ（center の PendingAsk = AskBody から kind を除き at を足した物）。 */
export type PendingAsk = Omit<AskBody, "kind"> & { at: number };
