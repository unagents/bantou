/**
 * codex app-server（0.177.4）の JSON-RPC の型のうち、driver が使う物だけを手で写した物（計画の単位 X1）。
 * 出所: `codex app-server generate-ts`（0.177.4）の出力（InitializeParams・v2/ThreadStartParams 等）と設計 1.1 の 7・5 節。全部は取り込まない。
 * 未知の method・field で落ちない様に、どれも余分な field を許す（Loose）。
 */
export type Loose = { [key: string]: unknown };

export type RequestId = number | string;

export type JsonRpcError = { code: number; message: string; data?: unknown };

/** client → server / server → client の request。 */
export type JsonRpcRequest = { id: RequestId; method: string; params?: unknown };
/** 通知（id 無し）。 */
export type JsonRpcNotification = { method: string; params?: unknown };
/** response。 */
export type JsonRpcResponse = { id: RequestId; result?: unknown; error?: JsonRpcError };

export type ClientInfo = { name: string; title?: string | null; version: string };
export type InitializeParams = { clientInfo: ClientInfo; capabilities?: Loose | null } & Loose;
export type InitializeResponse = { userAgent: string; codexHome?: string; platformFamily?: string; platformOs?: string } & Loose;

/** 0.177.4 では string（"low" / "medium" / "high" 等）。 */
export type ReasoningEffort = string;
export type AskForApproval =
  | "untrusted"
  | "on-request"
  | { granular: { sandbox_approval: boolean; rules: boolean; skill_approval: boolean; request_permissions: boolean; mcp_elicitations: boolean } }
  | "never";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export type ThreadStartParams = {
  model?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: Loose | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
} & Loose;
export type Thread = { id: string } & Loose;
export type ThreadStartResponse = { thread: Thread; model?: string } & Loose;
export type ThreadResumeParams = { threadId: string } & Omit<ThreadStartParams, "threadId">;
export type ThreadResumeResponse = ThreadStartResponse;

export type UserInput =
  | { type: "text"; text: string; text_elements: Loose[] }
  | { type: "image"; url: string }
  | { type: "localImage"; path: string }
  | ({ type: string } & Loose);

export type TurnStartParams = {
  threadId: string;
  input: UserInput[];
  model?: string | null;
  effort?: ReasoningEffort | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  /** 最後の assistant の文を従わせる JSON schema */
  outputSchema?: Record<string, unknown> | null;
} & Loose;
export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress";
export type Turn = { id: string; status?: TurnStatus } & Loose;
export type TurnStartResponse = { turn: Turn } & Loose;
/** expectedTurnId は必須（今の turn と違えば失敗する）。 */
export type TurnSteerParams = { threadId: string; input: UserInput[]; expectedTurnId: string } & Loose;
export type TurnSteerResponse = Loose;
export type TurnInterruptParams = { threadId: string; turnId: string } & Loose;
export type TurnInterruptResponse = Loose;

/** server → client の許可の request の答え。 */
export type CommandExecutionApprovalDecision =
  | "accept"
  | "acceptForSession"
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: unknown } }
  | { applyNetworkPolicyAmendment: { network_policy_amendment: unknown } }
  | "decline"
  | "cancel";
export type FileChangeApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";
export type CommandExecutionRequestApprovalResponse = { decision: CommandExecutionApprovalDecision };
export type FileChangeRequestApprovalResponse = { decision: FileChangeApprovalDecision };

/** driver が知っている server → client の request の method（他も来うる。未知は handler に渡し、無ければ error）。 */
export const SERVER_REQUEST_METHODS = {
  commandExecutionApproval: "item/commandExecution/requestApproval",
  fileChangeApproval: "item/fileChange/requestApproval",
  permissionsApproval: "item/permissions/requestApproval",
  toolRequestUserInput: "item/tool/requestUserInput",
  mcpServerElicitation: "mcpServer/elicitation/request",
  toolCall: "item/tool/call",
} as const;

/** 通知の method（使う物だけ）。 */
export const NOTIFICATION_METHODS = {
  threadStarted: "thread/started",
  turnStarted: "turn/started",
  turnCompleted: "turn/completed",
  itemStarted: "item/started",
  itemCompleted: "item/completed",
  agentMessageDelta: "item/agentMessage/delta",
  tokenUsageUpdated: "thread/tokenUsage/updated",
  error: "error",
  accountUpdated: "account/updated",
} as const;

/** item の type（item/started・completed の params.item.type）。 */
export type ThreadItemType =
  | "userMessage"
  | "agentMessage"
  | "reasoning"
  | "commandExecution"
  | "fileChange"
  | "mcpToolCall"
  | "webSearch"
  | "plan";
