import { type SchemaIssue, type Validation } from './result.js';
import type { AgentInstance, AgentPlugin, RunHandle } from './plugin.js';
export declare function validateAgentPluginShape(mod: unknown): Validation<AgentPlugin>;
export declare function validateAgentInstanceShape(inst: unknown): Validation<AgentInstance>;
export declare function validateRunHandleShape(h: unknown): Validation<RunHandle>;
export type SequenceViolationCode = 'invalid_event' | 'request_id_mismatch' | 'seq_gap' | 'missing_terminal' | 'duplicate_terminal' | 'event_after_terminal';
export interface SequenceViolation {
    code: SequenceViolationCode;
    index: number;
    message: string;
    issues?: SchemaIssue[];
}
/**
 * プラグインが出した生のイベント列が規約に合うかを検査する（適合性チェック）。
 * 規約: 各イベントが妥当／requestId一致／seq が 0 から連番／終端がちょうど1回で最後。
 * runtime は同じ規約で「重複終端・終端後イベントを落とす」「終端不足を共通失敗で閉じる」。
 */
export declare function checkEventSequence(events: readonly unknown[], expectedRequestId?: string): SequenceViolation[];
