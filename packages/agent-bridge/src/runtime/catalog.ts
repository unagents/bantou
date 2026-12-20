/** モデルの選択の検証と、保存済みの値の分類（Issue #4）。browser から読める（node の module を import しない）。 */
import type { AgentManifest, CatalogModel, ModelCatalog } from "./manifest.ts";

export type ModelSelectionErrorCode = "unknown_model" | "wrong_plugin" | "catalog_unavailable" | "model_required";

export class ModelSelectionError extends Error {
  readonly code: ModelSelectionErrorCode;
  readonly pluginId?: string;
  constructor(code: ModelSelectionErrorCode, message: string, pluginId?: string) {
    super(message);
    this.name = "ModelSelectionError";
    this.code = code;
    this.pluginId = pluginId;
  }
}

/** catalog に無い、保存済みの model の値（読取専用）。新しい定義・編集では選べない。 */
export type LegacyModel = { readonly kind: "legacy"; readonly value: string };

export type StoredModelClass =
  | { kind: "selected"; id: string; value: string }
  | { kind: "legacy"; value: string }
  | { kind: "unresolved" };

type CatalogSource = Pick<AgentManifest, "id" | "catalog">;
/** manifest と、plugin を明示した catalog のどちらでも受ける。 */
export type SelectionSource = CatalogSource | { id: string; catalog: ModelCatalog | null };

/**
 * 新しく選ぶ時の検証。id で選び、provider に渡す value へ変えるのはここだけ（value を id として受けない）。
 * `pluginId` は選んだ側の plugin。source の id と違えば `wrong_plugin`。
 */
export function resolveSelection(source: SelectionSource | null | undefined, pluginId: string, modelId: string | null | undefined): string {
  if (typeof modelId !== "string" || !modelId.trim()) throw new ModelSelectionError("model_required", "model id is required", pluginId);
  if (!source || source.id !== pluginId) throw new ModelSelectionError("wrong_plugin", `model ${modelId} is not for plugin ${pluginId}`, pluginId);
  if (!source.catalog) throw new ModelSelectionError("catalog_unavailable", `model catalog of ${pluginId} is unavailable`, pluginId);
  const m = source.catalog.models.find((x: CatalogModel) => x.id === modelId);
  if (!m) throw new ModelSelectionError("unknown_model", `unknown model id for ${pluginId}: ${modelId}`, pluginId);
  return m.value;
}

/**
 * 保存済みの値の分類。記録に在る model の文字列は「実行時に provider へ渡した値」なので、value とだけ照合する（id とは照合しない）。
 * 一致 → selected、他の値 → legacy、無い・空 → unresolved。
 */
export function classifyStoredModel(catalog: ModelCatalog | null | undefined, stored: string | null | undefined): StoredModelClass {
  if (typeof stored !== "string" || !stored.trim()) return { kind: "unresolved" };
  const m = catalog?.models.find((x) => x.value === stored);
  return m ? { kind: "selected", id: m.id, value: m.value } : { kind: "legacy", value: stored };
}

/**
 * 新しい記録が別の項目に持つ id からの読み出し。catalog に無くなった id は `unknown_model`（別のモデルに替えない）。
 * catalog が無ければ `catalog_unavailable`、id が空なら `model_required`。
 */
export function resolveStoredId(catalog: ModelCatalog | null | undefined, storedId: string | null | undefined): { id: string; value: string } {
  if (typeof storedId !== "string" || !storedId.trim()) throw new ModelSelectionError("model_required", "stored model id is empty");
  if (!catalog) throw new ModelSelectionError("catalog_unavailable", "model catalog is unavailable");
  const m = catalog.models.find((x) => x.id === storedId);
  if (!m) throw new ModelSelectionError("unknown_model", `stored model id is no longer in the catalog: ${storedId}`);
  return { id: m.id, value: m.value };
}

export const isLegacyModel = (v: unknown): v is LegacyModel =>
  typeof v === "object" && v !== null && (v as { kind?: unknown }).kind === "legacy" && typeof (v as { value?: unknown }).value === "string";

/**
 * 新しい定義・編集で受ける選択。`{kind:"legacy"}` は型でも実行時でも断る（`unknown_model`）。
 * 受けるのは id の文字列だけで、検証済みの value を返す。
 */
export function resolveNewSelection(source: SelectionSource | null | undefined, pluginId: string, selection: string | null | undefined): string {
  if (isLegacyModel(selection)) throw new ModelSelectionError("unknown_model", "legacy model cannot be selected", pluginId);
  return resolveSelection(source, pluginId, selection);
}
