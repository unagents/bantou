import { type Failure } from './errors.js';
import { type TerminalEvent } from './events.js';
import { IssueCollector, type JsonObject, type Validation } from './result.js';
import type { ApprovalRequest, StartRequest } from './plugin.js';
/**
 * エージェント共通契約 v2（仕様 §6）。型と実行時スキーマ、依存なしの検査関数だけを置く（I/O・コード実行なし）。
 * v1 の型・スキーマ（events.ts）は残す。
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue;
};
/** 取得できない値は known: false の 1 方式で表す。null・空文字・空オブジェクト・0 で代用しない。 */
export type Known<T> = {
    known: true;
    value: T;
} | {
    known: false;
};
interface EventBase {
    requestId: string;
    seq: number;
}
export declare const BLOCK_KINDS: readonly ["text", "reasoning_summary"];
export type BlockKind = (typeof BLOCK_KINDS)[number];
export declare const TOOL_OUTCOMES: readonly ["succeeded", "failed", "denied", "interrupted"];
export type ToolOutcome = (typeof TOOL_OUTCOMES)[number];
export declare const AGENT_STATES: readonly ["starting", "idle", "running", "waiting_input"];
export type AgentState = (typeof AGENT_STATES)[number];
export declare const TURN_RESULTS: readonly ["completed", "failed", "cancelled"];
export type TurnResult = (typeof TURN_RESULTS)[number];
export declare const TASK_PHASES: readonly ["started", "updated", "ended"];
export type TaskPhase = (typeof TASK_PHASES)[number];
export declare const NOTICE_LEVELS: readonly ["info", "warn", "error"];
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];
export declare const APPROVAL_KINDS: readonly ["operation", "plan"];
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export declare const APPROVAL_RESOLUTIONS: readonly ["approved", "denied", "withdrawn", "expired"];
export type ApprovalResolution = (typeof APPROVAL_RESOLUTIONS)[number];
export declare const QUESTION_RESOLUTIONS: readonly ["answered", "cancelled", "withdrawn", "expired"];
export type QuestionResolution = (typeof QUESTION_RESOLUTIONS)[number];
export interface MessageDeltaEvent extends EventBase {
    type: 'message.delta';
    messageId: string;
    blockIndex: number;
    block: BlockKind;
    textDelta: string;
    parentCallId?: string;
}
export interface MessageBlockEvent extends EventBase {
    type: 'message.block';
    messageId: string;
    blockIndex: number;
    block: BlockKind;
    text: string;
    parentCallId?: string;
}
export interface ToolCalledEvent extends EventBase {
    type: 'tool.called';
    callId: string;
    name: string;
    input: Known<JsonValue>;
    parentCallId?: string;
}
export interface ToolFinishedEvent extends EventBase {
    type: 'tool.finished';
    callId: string;
    outcome: ToolOutcome;
    output: Known<string>;
    parentCallId?: string;
}
export interface StateEvent extends EventBase {
    type: 'state';
    state: AgentState;
}
/** failure は failed の時は必須、他では持たない。 */
export interface TurnEndedEvent extends EventBase {
    type: 'turn.ended';
    result: TurnResult;
    failure?: Failure;
}
/** result は ended の時は必須、他では持たない。 */
export interface TaskEvent extends EventBase {
    type: 'task';
    taskId: string;
    phase: TaskPhase;
    parentCallId?: string;
    summary?: string;
    result?: Known<TurnResult>;
}
export interface NoticeEvent extends EventBase {
    type: 'notice';
    level: NoticeLevel;
    code: string;
    text: string;
}
/** 測定対象は今回のコンテキストだけ。両方 known: false なら出さない。 */
export interface ContextUsageEvent extends EventBase {
    type: 'context.usage';
    scope: 'current_context';
    usedTokens: Known<number>;
    limitTokens: Known<number>;
}
export interface ApprovalOperation {
    name: string;
    target?: string;
    input: Known<JsonValue>;
}
export interface ApprovalRequestedEvent extends EventBase {
    type: 'approval.requested';
    approvalId: string;
    kind: ApprovalKind;
    summary: string;
    operation: ApprovalOperation;
}
export interface ApprovalResolvedEvent extends EventBase {
    type: 'approval.resolved';
    approvalId: string;
    resolution: ApprovalResolution;
}
export interface QuestionOption {
    id: string;
    label: string;
    description?: string;
}
export type Question = {
    id: string;
    text: string;
    answer: 'single' | 'multiple';
    required: boolean;
    options: QuestionOption[];
} | {
    id: string;
    text: string;
    answer: 'text';
    required: boolean;
};
export interface QuestionRequestedEvent extends EventBase {
    type: 'question.requested';
    questionRequestId: string;
    questions: Question[];
}
export interface QuestionResolvedEvent extends EventBase {
    type: 'question.resolved';
    questionRequestId: string;
    resolution: QuestionResolution;
}
export type RunEventV2 = MessageDeltaEvent | MessageBlockEvent | ToolCalledEvent | ToolFinishedEvent | StateEvent | TurnEndedEvent | TaskEvent | NoticeEvent | ContextUsageEvent | ApprovalRequestedEvent | ApprovalResolvedEvent | QuestionRequestedEvent | QuestionResolvedEvent | TerminalEvent;
export declare const EVENT_TYPES_V2: readonly ["message.delta", "message.block", "tool.called", "tool.finished", "state", "turn.ended", "task", "notice", "context.usage", "approval.requested", "approval.resolved", "question.requested", "question.resolved", "terminal"];
/** v2 の承認窓口の依頼。`approval.requested` と同じ項目を持つ。 */
export interface ApprovalRequestV2 extends ApprovalRequest {
    kind: ApprovalKind;
    operation: ApprovalOperation;
}
export type QuestionAnswer = {
    questionId: string;
    optionIds: string[];
} | {
    questionId: string;
    text: string;
};
export type QuestionReply = {
    questionRequestId: string;
    outcome: 'answered';
    answers: QuestionAnswer[];
} | {
    questionRequestId: string;
    outcome: 'cancelled';
};
export declare const QUESTION_REJECT_CODES: readonly ["question_unsupported", "question_unknown", "question_already_resolved", "question_expired", "question_invalid_answer", "question_delivery_failed"];
export type QuestionRejectCode = (typeof QUESTION_REJECT_CODES)[number];
export type AnswerResult = {
    accepted: true;
} | {
    accepted: false;
    code: QuestionRejectCode;
    message: string;
};
/** v2 で足す契約違反の code。どれも失敗の分類は `contract`（仕様 §6.6）。 */
export declare const CONTRACT_VIOLATION_CODES_V2: readonly ["plugin_event_forbidden", "request_id_reused", "question_request_invalid", "capability_violation", "interaction_violation", "event_correlation_invalid"];
export type ContractViolationCodeV2 = (typeof CONTRACT_VIOLATION_CODES_V2)[number];
/** 起動前の照合の不一致の code。どれも失敗の分類は `unsupported`（仕様 §6.7）。 */
export declare const START_MISMATCH_CODES_V2: readonly ["host_contract_unsupported", "interaction_unavailable", "interaction_mismatch", "output_capability_missing"];
export type StartMismatchCodeV2 = (typeof START_MISMATCH_CODES_V2)[number];
export declare const NOTICE_APPROVAL_UNAVAILABLE = "approval_unavailable";
export declare const NOTICE_QUESTION_UNAVAILABLE = "question_unavailable";
export declare const CONTEXT_USAGE_CAPABILITIES: readonly ["none", "used", "used_and_limit"];
export type ContextUsageCapability = (typeof CONTEXT_USAGE_CAPABILITIES)[number];
export declare const INTERACTION_LEVELS: readonly ["none", "optional", "required"];
export type InteractionLevel = (typeof INTERACTION_LEVELS)[number];
export interface OutputCapability {
    messageDelta: boolean;
    reasoningSummary: boolean;
    toolInput: boolean;
    toolOutput: boolean;
    task: boolean;
    contextUsage: ContextUsageCapability;
}
/** manifest v2 のモード。v1 の `ModeCapability`（id・send）へ足す。 */
export interface ModeCapabilityV2 {
    id: string;
    send: boolean;
    /** required: ホストが承認に応答できなければ起動しない。 */
    approval: InteractionLevel;
    /** required: ホストが質問に応答できなければ起動しない。 */
    question: InteractionLevel;
    output: OutputCapability;
}
export interface Interaction {
    approval: boolean;
    question: boolean;
}
export interface RequiredOutput {
    messageDelta?: true;
    reasoningSummary?: true;
    toolInput?: true;
    toolOutput?: true;
    task?: true;
    contextUsage?: 'used' | 'used_and_limit';
}
/** ホストが `start` へ渡す依頼（v1 の `StartRequest` へ足す）。 */
export interface StartRequestV2 extends StartRequest {
    /** ホストが読める契約版。省略時は [1]。 */
    hostContractVersions?: number[];
    /** ホストが応答できる対話。省略時は { approval: hostDeps.requestApproval が在るか, question: false }。 */
    interaction?: Interaction;
    /** ホストが必須とする出力。 */
    requiredOutput?: RequiredOutput;
}
/** runtime が v2 のプラグインの `start` へ渡す依頼。照合済みの `interaction` を持つ。 */
export interface PluginStartRequestV2 extends StartRequest {
    interaction: Interaction;
}
/** v2 のプラグインが返す run ハンドル。 */
export interface PluginRunHandleV2 {
    events: AsyncIterable<RunEventV2>;
    send?(message: unknown): Promise<void>;
    interrupt(): Promise<void>;
    close(): Promise<void>;
    /** 受理済みの回答・取り消しを 1 回だけ受け取る。質問を出すモードでは必須。 */
    answerQuestion?(reply: QuestionReply): Promise<void>;
}
export declare function isJsonValue(v: unknown, depth?: number): v is JsonValue;
/** v2 のイベントのスキーマ検証。未知の type・未知の項目を拒否する。相関・能力・状態は見ない。 */
export declare function validateEventV2(input: unknown): Validation<RunEventV2>;
/** v2 の承認窓口の依頼（プラグイン → runtime）のスキーマ検証。 */
export declare function validateApprovalRequestV2(input: unknown): Validation<ApprovalRequestV2>;
/**
 * `question.requested` の中身の検査（スキーマを通った後）。違反は契約違反 `question_request_invalid`。
 * 違反の文面を返す。問題が無ければ undefined。
 */
export declare function checkQuestionRequest(questions: readonly Question[]): string | undefined;
/** 回答から `questionRequestId` だけを読む。読めなければ undefined。 */
export declare function readQuestionRequestId(reply: unknown): string | undefined;
export type ResolvedReply = {
    ok: true;
    reply: QuestionReply;
} | {
    ok: false;
    message: string;
};
/**
 * 回答の検査（仕様 §6.4）。通った時は、プラグインへ渡す形（必須でない質問の空の回答を省いた物）を返す。
 * 違反は `question_invalid_answer` で拒否する。runtime は空白を削らない。
 */
export declare function resolveQuestionReply(questions: readonly Question[], input: unknown): ResolvedReply;
/** 宣言した能力と食い違うイベントか（仕様 §6.2 の表）。食い違えば文面を返す。違反は `capability_violation`。 */
export declare function checkCapability(e: RunEventV2, output: OutputCapability): string | undefined;
/** manifest v2 のモードの追加項目（approval・question・output）を検査して読む。 */
export declare function checkModeV2Fields(c: IssueCollector, p: string, m: JsonObject): Pick<ModeCapabilityV2, 'approval' | 'question' | 'output'> | undefined;
export declare function isModeV2(m: {
    id: string;
    send: boolean;
}): m is ModeCapabilityV2;
export type StartNegotiation = {
    ok: true;
    interaction: Interaction;
} | {
    ok: false;
    code: StartMismatchCodeV2 | 'invalid_start_request';
    message: string;
};
export interface StartNegotiationInput {
    /** プラグインの manifest の契約版（runtime が扱える版である事は確認済み）。 */
    contractVersion: number;
    mode: {
        id: string;
        send: boolean;
    } | ModeCapabilityV2;
    /** ホストの依頼。`hostContractVersions`・`interaction`・`requiredOutput` だけを読む。 */
    request: unknown;
    /** `hostDeps.requestApproval` が在るか。 */
    hasApprovalWindow: boolean;
}
/**
 * 起動前の照合（仕様 §6.7）。プラグインのコードを起動する前に呼ぶ。不一致は分類 `unsupported`。
 * 順は表のとおり: 契約版 → required の対話 → 窓口の有無 → 必須の出力。
 */
export declare function negotiateStart(a: StartNegotiationInput): StartNegotiation;
export {};
