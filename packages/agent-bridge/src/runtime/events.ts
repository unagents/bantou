// 正本は packages/agent-plugin-contract。ここは既存の import を保つ再 export。
export { CONVERSATION_EVENT_KINDS } from "@agent-hand/bantou-agent-plugin-contract";
export type { ClientRef, AttachmentRef, UserMessageBody, AssistantBlockBody, ToolCallBody, ToolResultBody, AskBody, AskResolvedBody, TaskBody, StatusBody, TurnEndBody, ContextBody, DividerBody, NoticeBody, ResyncBody, ConversationEventBody, ConversationEventKind, RunOutcome, RunUsage, RunResult, RunEnd, ProviderSessionBody, AskOrderMark, SendWaitMark, RuntimeEvent } from "@agent-hand/bantou-agent-plugin-contract";
