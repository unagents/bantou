/**
 * 会話の event の語彙の正本。center の `conversation/types.ts` はここから再 export する（写しは無い）。
 * 新しい語彙を足す時はここに足す。`RunEnd` だけは契約が要る run の終端（ok / error / cancelled と結果）。
 * browser から読める（node の module を import しない）。
 */
import type { RunErrorCode } from "./errors.ts";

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
/**
 * `basis: "last-input"` = 直近のメインリクエストに送った入力（窓・％ は無い。percentage は 0 の置き物で読まない）。
 * `unmeasured: true` = 測れなかった（前の値を消す。数値は置き物）。どちらも JAI だけが付ける。無ければ従来（claude / codex）の意味。
 */
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number; windowTokens?: number; model?: string; basis?: "last-input"; unmeasured?: true };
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

export type RunOutcome = "ok" | "error" | "cancelled";
/** 片方だけ分かる時に値を落とさないよう、各項目は null を取れる。両方 null の時は usage を付けない。 */
export type RunUsage = { contextTokens: number | null; contextWindow: number | null };
/** 1 run の結果。終端の event に載る。error の時は `error` が付く。 */
export type RunResult = {
  outcome: RunOutcome;
  /** provider 側の会話の id（次の resumeRef にする） */
  providerSessionId?: string;
  finalText?: string;
  /** outputSchema を渡し、その schema で検証済みの時だけ付く */
  structuredOutput?: unknown;
  usage?: RunUsage;
  durationMs?: number;
  /** 子 process を止めた signal（無ければ null / 省略） */
  signal?: string | null;
  timedOut?: boolean;
  error?: { code: RunErrorCode; message: string };
  /** cancelled の理由（読み手が途中でやめた・close など） */
  reason?: string;
};

/** run の終端。1 run に必ず 1 回（runtime の包みが守る）。seq / at / sessionId は host が付ける。 */
export type RunEnd = { kind: "run_end"; result: RunResult };

/** plugin が流し、handle.events に出る物。 */
export type RuntimeEvent = ConversationEventBody | RunEnd;
