import { type SchemaIssue, type Validation } from './result.js';
/**
 * 出力 message の共通契約（9 種）。正本は bantou の agent-message-formats.md。
 * kind と sessionId は Framework が付ける。作者は MessageWriter へそれ以外の欄だけを渡す。
 */
export type ClientRef = {
    kind: string;
    id?: string;
    label?: string;
};
export type AttachmentRef = {
    id: string;
    name?: string;
    mimeType?: string;
};
export type RunUsage = {
    contextTokens: number | null;
    contextWindow: number | null;
};
/** 値の集合は利用側が正本を持つ。Framework は空でない文字列である事だけを検査する。 */
export type RunErrorCode = string;
export type UserMessageBody = {
    kind: 'user_message';
    sessionId: string;
    text: string;
    attachments?: AttachmentRef[];
    from: ClientRef;
    queued: boolean;
    undelivered?: boolean;
};
export type AssistantBlockBody = {
    kind: 'assistant_block';
    sessionId: string;
    messageId: string;
    index: number;
    block: 'text' | 'thinking';
    text: string;
    thinkingTokens?: number;
    parentToolUseId?: string;
};
export type ToolCallBody = {
    kind: 'tool_call';
    sessionId: string;
    toolUseId: string;
    name: string;
    input: unknown;
    parentToolUseId?: string;
    truncated?: boolean;
    originalBytes?: number;
};
export type ToolResultBody = {
    kind: 'tool_result';
    sessionId: string;
    toolUseId: string;
    content: unknown;
    isError: boolean;
    outcome?: 'denied' | 'interrupted';
    backgrounded?: true;
    parentToolUseId?: string;
    truncated?: boolean;
    originalBytes?: number;
};
export type TaskBody = {
    kind: 'task';
    sessionId: string;
    taskId: string;
    phase: 'started' | 'updated' | 'notification';
    toolUseId?: string;
    summary?: string;
    taskType?: string;
    backgrounded?: boolean;
    taskStatus?: string;
    ownedBySubagent?: true;
};
export type StatusBody = {
    kind: 'status';
    sessionId: string;
    state: 'starting' | 'idle' | 'running' | 'waiting_ask' | 'stopped' | 'error';
    permissionMode?: string;
    model?: string;
    cause?: 'output';
    record?: true;
    stateOnly?: true;
};
export type ContextBody = {
    kind: 'context';
    sessionId: string;
    totalTokens: number;
    percentage: number;
    windowTokens?: number;
    model?: string;
};
export type ResultBody = {
    kind: 'result';
    sessionId: string;
    type: 'success' | 'error' | 'aborted';
    finalText?: string;
    structuredOutput?: unknown;
    usage?: RunUsage;
    durationMs?: number;
    signal?: string | null;
    timedOut?: boolean;
    error?: {
        code: RunErrorCode;
        message: string;
    };
    reason?: string;
};
export type NoticeBody = {
    kind: 'notice';
    sessionId: string;
    level: 'info' | 'warn' | 'error';
    code: string;
    text: string;
    toolUseId?: string;
    agentId?: string;
};
export type Message = UserMessageBody | AssistantBlockBody | ToolCallBody | ToolResultBody | TaskBody | StatusBody | ContextBody | ResultBody | NoticeBody;
export type MessageKind = Message['kind'];
export declare const MESSAGE_KINDS: readonly ["user_message", "assistant_block", "tool_call", "tool_result", "task", "status", "context", "result", "notice"];
export declare function isMessageKind(v: unknown): v is MessageKind;
/** MessageWriter へ渡された欄（kind・sessionId を含まない）を検査する。問題が無ければ空の配列。 */
export declare function validateMessagePayload(kind: unknown, body: unknown): SchemaIssue[];
/** stream に流れた message（kind・sessionId を含む）を検査する。利用側・試験で使う。 */
export declare function validateMessage(v: unknown): Validation<Message>;
