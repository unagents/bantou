// 固定の catalog だけの入口（plugin の実装を読み込まずに使う。center の定義の検証が使う）。
export { claudeCatalog } from "./claude/catalog.ts";
export { codexCatalog } from "./codex/catalog.ts";
export { jaiCatalogFrom } from "./jai/catalog.ts";
