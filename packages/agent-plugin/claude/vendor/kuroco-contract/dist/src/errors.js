/** 失敗分類。別版・別モデル・別プラグイン・別認証への代替はどの分類でも行わない。 */
export const FAILURE_CATEGORIES = [
    'unsupported', // 未対応（モデル・モード・設定・依存・ターゲット）
    'fetch', // 取得失敗
    'integrity', // 整合性失敗（ハッシュ・展開物）
    'contract', // 契約不一致（manifest・export・イベント・契約版）
    'load', // ロード失敗
    'start', // 起動失敗（probe/start の例外・拒否）
    'run', // 実行中の例外・終端不足（途中例外）
    'aborted', // 中断
];
export class KurocoError extends Error {
    category;
    code;
    constructor(category, code, message, options) {
        super(message, options);
        this.name = 'KurocoError';
        this.category = category;
        this.code = code;
    }
    toFailure() {
        return { category: this.category, code: this.code, message: this.message };
    }
}
export function isFailureCategory(v) {
    return typeof v === 'string' && FAILURE_CATEGORIES.includes(v);
}
