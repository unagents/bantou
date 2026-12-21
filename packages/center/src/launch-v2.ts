// 起動要求の選択 version 2（protocol 2.6.0 / external-plugin-catalog §2.3）の組み立て。
// 載せるのは pluginId・modelId・pluginVersion（その時のカタログの採用版）・catalogRevision だけ。設定本体・取得先・認証・起動命令は載せない。
import type { AgentSelectionV2 } from "@agent-hand/bantou-protocol";

/** Center のカタログの、起動要求の組み立てに要る読み口。 */
export interface LaunchCatalogView {
  /** その時のカタログ（revision と、pluginId ごとの採用版・有効か）。 */
  snapshot(): { revision: number; plugins: ReadonlyArray<{ pluginId: string; enabled: boolean; pluginVersion: string }> };
  /**
   * 採用版の manifest が持つモデルの id。manifest を Center が持たない（Server が取得して照合する）時は undefined。
   * 配置の有無とは無関係（未配置を理由に止めない）。
   */
  modelIds?(pluginId: string, pluginVersion: string): readonly string[] | undefined;
}

export type SelectionV2Result =
  | { ok: true; selection: AgentSelectionV2 }
  | { ok: false; reason: "unknown-plugin" | "disabled-plugin" | "unknown-model"; message: string };

export function buildSelectionV2(view: LaunchCatalogView, sel: { pluginId: string; modelId: string }): SelectionV2Result {
  const cat = view.snapshot();
  const p = cat.plugins.find((x) => x.pluginId === sel.pluginId);
  if (!p) return { ok: false, reason: "unknown-plugin", message: `カタログに「${sel.pluginId}」が無い。送らない（別のエージェント・モデルには替えない。選び直すか、選択を消す）` };
  if (!p.enabled) return { ok: false, reason: "disabled-plugin", message: `カタログで「${sel.pluginId}」が無効になっている。送らない（別のエージェント・モデルには替えない。選び直すか、選択を消す）` };
  const models = view.modelIds?.(p.pluginId, p.pluginVersion);
  if (models !== undefined && !models.includes(sel.modelId)) return { ok: false, reason: "unknown-model", message: `採用版 ${p.pluginVersion} の「${sel.pluginId}」にモデル「${sel.modelId}」が無い。送らない（別のモデルには替えない。選び直すか、選択を消す）` };
  return { ok: true, selection: { version: 2, pluginId: sel.pluginId, modelId: sel.modelId, pluginVersion: p.pluginVersion, catalogRevision: cat.revision } };
}

/**
 * カタログの store と配布版の manifest から LaunchCatalogView を作る。モデルの正本は採用版の manifest（§2.1）。
 * manifest が読めない（未取得・壊れ・配布が無い）時は modelIds が undefined を返し、断らずに送って Server に照合を任せる。
 */
export function launchCatalogOf(
  store: { snapshot(): ReturnType<LaunchCatalogView["snapshot"]> },
  distribution?: { manifestOf(p: { pluginId: string; pluginVersion: string }): { models: { models: ReadonlyArray<{ id: string }> } } | null },
): LaunchCatalogView {
  return {
    snapshot: () => store.snapshot(),
    modelIds: (pluginId, pluginVersion) => {
      const m = distribution?.manifestOf({ pluginId, pluginVersion });
      return m ? m.models.models.map((x) => x.id) : undefined;
    },
  };
}
