import { validateCatalog, type ModelCatalog } from "../../runtime/manifest.ts";

/**
 * JAI の catalog は非公開の SDK から SDK を置く時に作る（`scripts/jai/sdk.mjs` が置き場の `models.json` を書く）。値は repo にも公開の成果物にも入れない。
 * `raw` = 生成された `models.json` の中身。無ければ null（= 使えない。選ぶと `catalog_unavailable`）。
 * 在るのに壊れていれば `invalid_manifest` を投げる（build を落とす）。
 */
export function jaiCatalogFrom(raw: unknown): ModelCatalog | null {
  return raw === undefined || raw === null ? null : validateCatalog(raw);
}
