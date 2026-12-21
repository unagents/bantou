/** plugin が持つ manifest（実行の I/F 側）と model catalog の型。browser から読める。検証の実装は host（agent-bridge）が持つ。 */
export const MANIFEST_SCHEMA_VERSION = 1 as const;
export type AgentTransport = "cli" | "sdk" | "native-sdk";

export type AgentCapabilities = {
  interactive: boolean;
  worker: boolean;
  resume: boolean;
  interrupt: boolean;
  approval: boolean;
  usage: boolean;
};

export const CATALOG_SCHEMA_VERSION = 1 as const;
/** id = 保存・選択に使う安定した識別子、value = provider に渡す値（`--model` など）。 */
export type CatalogModel = { id: string; label: string; value: string };
/** 選べるモデルの一覧（Issue #4）。recommendedModelId は models の id のどれか。 */
export type ModelCatalog = { schemaVersion: typeof CATALOG_SCHEMA_VERSION; recommendedModelId: string; models: CatalogModel[] };

export type AgentManifest = {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  id: string;
  label: string;
  transport: AgentTransport;
  capabilities: AgentCapabilities;
  /** null = モデル一覧を用意できない（JAI の SDK が無い等）。選ぶと `catalog_unavailable`。 */
  catalog: ModelCatalog | null;
};
