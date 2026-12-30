/**
 * パック内の相対パス検証。絶対パス・`..`・空/`.`セグメント・バックスラッシュ・
 * スキーム（`:`）・NUL を拒否する。リンクの検出は展開側（runtime）の責務。
 */
export declare function checkPackRelativePath(p: string, extensions: readonly string[]): string | undefined;
export declare const SETTING_KEY_PATTERN: RegExp;
export declare const PLUGIN_ID_PATTERN: RegExp;
export declare const VERSION_PATTERN: RegExp;
export declare const SHA256_PATTERN: RegExp;
