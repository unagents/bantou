import { type Failure } from './errors.js';
import { type Validation } from './result.js';
export declare const TERMINAL_STATUSES: readonly ["completed", "failed", "cancelled"];
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];
interface EventBase {
    /** 依頼ID。runごとの分離キー。 */
    requestId: string;
    /** run内で 0 から連番。順序維持の検査に使う。 */
    seq: number;
}
export interface OutputEvent extends EventBase {
    type: 'output';
    text: string;
}
/** 承認待ち。可否の判断はホスト、変換はプラグイン。 */
export interface ApprovalEvent extends EventBase {
    type: 'approval';
    approvalId: string;
    summary: string;
}
/** 終端。run につき1回。`failed` は failure 必須、他は failure なし。 */
export interface TerminalEvent extends EventBase {
    type: 'terminal';
    status: TerminalStatus;
    failure?: Failure;
}
export type RunEvent = OutputEvent | ApprovalEvent | TerminalEvent;
export declare function isTerminalEvent(e: RunEvent): e is TerminalEvent;
export declare function validateEvent(input: unknown): Validation<RunEvent>;
export {};
