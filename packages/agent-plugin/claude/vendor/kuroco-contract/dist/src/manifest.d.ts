import { SCHEMA_VERSION } from './version.js';
import { type Validation } from './result.js';
import { type Target } from './target.js';
export type SettingValue = string | number | boolean;
export type SettingType = 'string' | 'number' | 'boolean';
export interface SettingDef {
    type: SettingType;
    default?: SettingValue;
    required?: boolean;
    /** 選べる値の一覧（`type` と同じ型）。指定があれば、`default` と start 時に渡す値はこの中に限る。 */
    values?: SettingValue[];
}
export interface ModeCapability {
    /**
     * モードの識別子。自由な文字列で、契約は語彙を固定しない（ホスト製品に依存しない）。
     * `start` の `mode` はこの id との完全一致だけを受け、別モードへの代替はしない。
     */
    id: string;
    /** このモードで `send` を受け付けるか。 */
    send: boolean;
}
export interface Capabilities {
    modes: ModeCapability[];
    /** `resumeRef` によるセッション再開に対応するか。 */
    resume: boolean;
}
export interface ModelEntry {
    id: string;
    displayName: string;
    default?: boolean;
}
export interface PluginManifest {
    schemaVersion: typeof SCHEMA_VERSION;
    pluginId: string;
    version: string;
    contractVersion: number;
    /** パック内ESMファイルへの相対パス。 */
    entrypoint: string;
    capabilities: Capabilities;
    targets: Target[];
    models: ModelEntry[];
    settings: Record<string, SettingDef>;
}
/** パックのルート索引: pluginId → manifest相対パス。 */
export interface PackIndex {
    schemaVersion: typeof SCHEMA_VERSION;
    plugins: Record<string, string>;
}
export declare function validatePackIndex(input: unknown): Validation<PackIndex>;
export declare function validateManifest(input: unknown): Validation<PluginManifest>;
/** 契約版の照合。構造が正しくても、版が合わなければ「契約不一致」。 */
export declare function assertContractVersion(manifest: Pick<PluginManifest, 'contractVersion' | 'pluginId'>): void;
/**
 * 型付き設定を manifest の定義で検証する。未宣言キー・型違い・必須欠落・`values` 外の値を拒否し、
 * 既定値を補う。値の代替（別の既定への置換等）はしない。
 */
export declare function resolveSettings(defs: Record<string, SettingDef>, given: Readonly<Record<string, unknown>> | undefined): Validation<Record<string, SettingValue>>;
