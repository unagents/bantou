# メッセージフォーマット定義一覧

Bantouのmessageフォーマット整理。`result` は新設計で確定した形式。その他の型は現行の参照定義。

| kind | Claudeに相当するmessage | Claudeの形式 |
|---|---|---|
| `user_message` | あり | `type: user`（replay設定時） |
| `assistant_block` | あり | `type: assistant` の `message.content[]` の `text / thinking` |
| `tool_call` | あり | `assistant` 内の `tool_use` |
| `tool_result` | あり | `user` 内の `tool_result` |
| `task` | あり | `system / task_started, task_progress, task_updated, task_notification` |
| `status` | あり | `system / session_state_changed`（設定時） |
| `context` | 条件付き | `assistant.context_usage`（/context実行時）、または `getContextUsage()` |
| `provider_session` | 専用messageなし | 各messageの `session_id` |
| `result` | あり | `type: result` |
| `notice` | あり | `system / informational`、エラーは `result` |

## message定義

```ts
export type UserMessageBody = {
  kind: "user_message";
  text: string;
  attachments?: AttachmentRef[];
  from: ClientRef;
  queued: boolean;
  undelivered?: boolean };

export type AssistantBlockBody = {
  kind: "assistant_block";
  messageId: string;
  index: number;
  block: "text" | "thinking";
  text: string;
  thinkingTokens?: number;
  parentToolUseId?: string };

export type ToolCallBody = {
  kind: "tool_call";
  toolUseId: string;
  name: string;
  input: unknown;
  parentToolUseId?: string;
  truncated?: boolean;
  originalBytes?: number };

export type ToolResultBody = {
  kind: "tool_result";
  toolUseId: string;
  content: unknown;
  isError: boolean;
  outcome?: "denied" | "interrupted";
  backgrounded?: true;
  parentToolUseId?: string;
  truncated?: boolean;
  originalBytes?: number };

export type TaskBody = {
  kind: "task";
  taskId: string;
  phase: "started" | "updated" | "notification";
  toolUseId?: string;
  summary?: string;
  taskType?: string;
  backgrounded?: boolean;
  taskStatus?: string;
  ownedBySubagent?: true };

export type StatusBody = {
  kind: "status";
  state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error";
  permissionMode?: string;
  model?: string;
  cause?: "output";
  record?: true;
  stateOnly?: true };

export type ContextBody = {
  kind: "context";
  totalTokens: number;
  percentage: number;
  windowTokens?: number;
  model?: string };

export type ProviderSessionBody = {
  kind: "provider_session";
  id: string;
  prev: string | null };

export type ResultBody = {
  kind: "result";
  type: "success" | "error" | "interrupted";
  providerSessionId?: string;
  finalText?: string;
  structuredOutput?: unknown;
  usage?: RunUsage;
  durationMs?: number;
  signal?: string | null;
  timedOut?: boolean;
  error?: { code: RunErrorCode; message: string };
  reason?: string;
};

export type NoticeBody = {
  kind: "notice";
  level: "info" | "warn" | "error";
  code: string;
  text: string;
  toolUseId?: string;
  agentId?: string };
```

## 参照型

```ts
export type ClientRef = {
  kind: string;
  id?: string;
  label?: string };

export type AttachmentRef = { id: string;
  name?: string;
  mimeType?: string };

export type RunUsage = { contextTokens: number | null;
  contextWindow: number | null };


```

`RunErrorCode` は[既存型](https://github.com/unagents/bantou/blob/develop/packages/agent-bridge/src/runtime/errors.ts)を参照。

参照元：[現行runtime/events.ts](https://github.com/unagents/bantou/blob/develop/packages/agent-bridge/src/runtime/events.ts)・[Claude Agent SDK公式型定義](https://code.claude.com/docs/en/agent-sdk/typescript#message-types)。
