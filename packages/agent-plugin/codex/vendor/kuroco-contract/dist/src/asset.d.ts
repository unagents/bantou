import { IssueCollector, type JsonObject, type Validation } from './result.js';
/** 配布アセットの根に置く manifest の名前。 */
export declare const ASSET_MANIFEST_FILE = "manifest.json";
export declare const isReservedName: (s: string) => boolean;
/** key は表示名を兼ねる参照キーで一意。value は実モデル名で重複してよい。 */
export interface AssetModel {
    key: string;
    value: string;
}
export interface AssetAgent {
    /** アセット内の相対パス（先頭の `./` は除いた形）。 */
    entry: string;
    models: AssetModel[];
    defaultModel: string;
}
export interface AssetManifest {
    /** アセット自身の版。 */
    version: string;
    agents: Record<string, AssetAgent>;
}
/** models と defaultModel の検査（配布 manifest と管理用 manifest で共通）。 */
export declare function checkAssetModels(c: IssueCollector, path: string, o: JsonObject): {
    models: AssetModel[];
    defaultModel: string;
} | undefined;
/** 配布アセットの manifest.json を、コードを読み込まずに検査する。 */
export declare function validateAssetManifest(v: unknown): Validation<AssetManifest>;
