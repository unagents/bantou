/** 実行時スキーマ検証の結果型と、依存なしの検証ヘルパ。 */
export interface SchemaIssue {
    /** 例: `models[0].id` */
    path: string;
    code: string;
    message: string;
}
export type Validation<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    issues: SchemaIssue[];
};
export type JsonObject = {
    [key: string]: unknown;
};
export declare class IssueCollector {
    readonly issues: SchemaIssue[];
    add(path: string, code: string, message: string): void;
    done<T>(value: () => T): Validation<T>;
}
export declare function isObject(v: unknown): v is JsonObject;
/** 既知キー以外を拒否する（未知フィールドの黙認をしない）。 */
export declare function rejectUnknownKeys(c: IssueCollector, path: string, o: JsonObject, known: readonly string[]): void;
export declare function join(path: string, key: string | number): string;
export declare function reqString(c: IssueCollector, path: string, o: JsonObject, key: string): string | undefined;
export declare function reqBoolean(c: IssueCollector, path: string, o: JsonObject, key: string): boolean | undefined;
export declare function reqArray(c: IssueCollector, path: string, o: JsonObject, key: string): unknown[] | undefined;
export declare function reqObject(c: IssueCollector, path: string, o: JsonObject, key: string): JsonObject | undefined;
export declare function checkSchemaVersion(c: IssueCollector, o: JsonObject, expected: number): void;
