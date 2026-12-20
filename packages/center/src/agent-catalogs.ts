// 種類（plugin id）ごとの model catalog を引く 1 か所。JAI は #7 でここへつなぐ（今は null = catalog_unavailable）。
import type { ModelCatalog, SelectionSource } from "@agent-hand/bantou-agent-bridge/runtime";
import { claudeCatalog, codexCatalog } from "@agent-hand/bantou-agent-bridge/plugins/catalogs";

const CATALOGS: Readonly<Record<string, ModelCatalog | null>> = {
  claude: claudeCatalog,
  codex: codexCatalog,
  jai: null, // #7 でつなぐ（SDK が在れば jaiCatalogFrom の結果）
};

/** その種類の catalog（得られない・知らない種類は null）。 */
export function catalogFor(kind: string): ModelCatalog | null {
  return Object.prototype.hasOwnProperty.call(CATALOGS, kind) ? (CATALOGS[kind] ?? null) : null;
}
/** named-agents の store に渡す形（検証は plugin id の一致も見る）。 */
export function selectionSourceOf(kind: string): SelectionSource {
  return { id: kind, catalog: catalogFor(kind) };
}
