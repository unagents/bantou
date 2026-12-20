import { validateCatalog, type ModelCatalog } from "@agent-hand/bantou-agent-runtime/manifest";

/**
 * JAI の catalog は非公開の SDK から build の時に作る（`scripts/build-jai-models.ts`）。値は repo に commit しない。
 * `raw` = 生成された `models.json` の中身。無ければ null（= 使えない。選ぶと `catalog_unavailable`）。
 * 在るのに壊れていれば `invalid_manifest` を投げる（build を落とす）。
 */
export function jaiCatalogFrom(raw: unknown): ModelCatalog | null {
  return raw === undefined || raw === null ? null : validateCatalog(raw);
}
