/** 失敗分類。別版・別モデル・別プラグイン・別認証への代替はどの分類でも行わない。 */
export declare const FAILURE_CATEGORIES: readonly ["unsupported", "fetch", "integrity", "contract", "load", "start", "run", "aborted"];
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];
/** シリアライズ可能な失敗。終端イベントとカタログ情報に載せる。 */
export interface Failure {
    category: FailureCategory;
    /** 機械判別用の短いコード。分類内で安定させる。 */
    code: string;
    message: string;
}
export declare class KurocoError extends Error {
    readonly category: FailureCategory;
    readonly code: string;
    constructor(category: FailureCategory, code: string, message: string, options?: {
        cause?: unknown;
    });
    toFailure(): Failure;
}
export declare function isFailureCategory(v: unknown): v is FailureCategory;
