/**
 * claude の選ぶ一覧に出す行（#160）。
 *
 * - モデルの定義は固定の catalog（models.json）だけ。claude 本体を起こして一覧を取る事はしない。
 * - models.json の版つきの実 ID の行は、公式の model deprecations で Active の物（2026-12-25 に確認。Mythos は limited availability なので入れない）。
 * - 通称（sonnet・opus・haiku・fable）と default の行は catalog に残す（保存済みの値を解くためだけ。選ぶ一覧には出さない）。
 */
import type { CatalogModel, ModelCatalog } from "../../runtime/manifest.ts";

/**
 * 選ぶ一覧に出す行（Center の agents・Server の能力の通知が使う）。
 * - 版つきの実 ID（`claude-` で始まる id）の行だけ。通称と default は出さない。
 * - 版つきの行が 1 行も無い catalog（試験で差し込んだ物など）は、default を除いた行を出す（一覧を空にしない）。
 * - `recommendedModelId` は出す行に在る時だけ（無ければ null）。
 */
export function claudeModelChoices(catalog: ModelCatalog): { models: CatalogModel[]; recommendedModelId: string | null } {
  const versioned = catalog.models.filter((m) => m.id.startsWith("claude-"));
  const models = versioned.length > 0 ? versioned : catalog.models.filter((m) => m.id !== "default");
  return { models, recommendedModelId: models.some((m) => m.id === catalog.recommendedModelId) ? catalog.recommendedModelId : null };
}
