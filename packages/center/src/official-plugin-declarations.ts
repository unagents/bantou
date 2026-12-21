// Bantou 公式 Claude／Codex の配布元宣言と初期版の整合性情報（external-plugin-catalog §3）。Center だけが持つ。Server には入れない。
// pluginId は既存の registry の ID（claude・codex）をそのまま使う。
// 実際の値（package 名・版・SHA-256）は公式の pack を作る作業（#82）で入れる。それまでは空 = Center は catalog の file を作らない。
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";

export const OFFICIAL_PLUGIN_DECLARATIONS: readonly CatalogPlugin[] = [];
