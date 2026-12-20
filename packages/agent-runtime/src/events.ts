/**
 * 会話の event の語彙。packages/center/src/conversation/types.ts の `ConversationEventBody` と同じ名前・同じ形の写し。
 * center を import できない（依存を戻さない）ので、ここに写す。食い違いは test/events-sync.test.ts が見張る。
 * 新しい語彙は作らない。ただし run の終端 `RunEnd` だけは契約が要る（ok / error / cancelled）。
 */
export type ClientRef = { kind: string; id?: string; label?: string };
export type AttachmentRef = { id: string; name?: string; mimeType?: string };

export type UserMessageBody = { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean; undelivered?: boolean };
export type AssistantBlockBody = { kind: "assistant_block"; messageId: string; index: number; block: "text" | "thinking"; text: string; thinkingTokens?: number; parentToolUseId?: string };
export type ToolCallBody = { kind: "tool_call"; toolUseId: string; name: string; input: unknown; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type ToolResultBody = { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; outcome?: "denied" | "interrupted"; backgrounded?: true; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type AskBody = { kind: "ask"; askId: string; type: "permission" | "question" | "plan"; toolName: string; input: unknown; description?: string; suggestions?: unknown; reason?: string | null };
export type AskResolvedBody = { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef };
export type TaskBody = { kind: "task"; taskId: string; phase: "started" | "updated" | "notification"; toolUseId?: string; summary?: string; taskType?: string; backgrounded?: boolean; taskStatus?: string; ownedBySubagent?: true };
export type StatusBody = { kind: "status"; state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error"; permissionMode?: string; model?: string };
export type TurnEndBody = { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string };
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number; windowTokens?: number; model?: string };
export type DividerBody = { kind: "divider"; reason: "resession" | "wake" | "clear" | "compact" | "restart" | "migrated" };
export type NoticeBody = { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string; toolUseId?: string; agentId?: string };
export type ResyncBody = { kind: "resync"; epoch: string };

export type ConversationEventBody =
  | UserMessageBody | AssistantBlockBody | ToolCallBody | ToolResultBody | AskBody | AskResolvedBody | TaskBody
  | StatusBody | TurnEndBody | ContextBody | DividerBody | NoticeBody | ResyncBody;

export type ConversationEventKind = ConversationEventBody["kind"];

export const CONVERSATION_EVENT_KINDS = [
  "user_message", "assistant_block", "tool_call", "tool_result", "ask", "ask_resolved", "task",
  "status", "turn_end", "context", "divider", "notice", "resync",
] as const satisfies readonly ConversationEventKind[];

/** run の終端。1 run に必ず 1 回（runtime の包みが守る）。seq / at / sessionId は host が付ける。 */
export type RunEnd = { kind: "run_end"; outcome: "ok" | "error" | "cancelled"; reason?: string };

/** plugin が流し、handle.events に出る物。 */
export type RuntimeEvent = ConversationEventBody | RunEnd;
