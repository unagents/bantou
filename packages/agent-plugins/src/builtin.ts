/**
 * 組み込みの registry。Center と Server の両方が使う（固定の一覧。外部の code は読まない）。
 * host に依る物（実行 file を決める口・JAI の起こし方・catalog の追加）は opts で受ける。
 */
import { createRegistry, type AgentPlugin, type AgentRegistry, type ModelCatalog } from "@agent-hand/bantou-agent-runtime";
import { claudeCatalog } from "./claude/catalog.ts";
import { createClaudePlugin, type ClaudePluginOptions } from "./claude/plugin.ts";
import { codexCatalog } from "./codex/catalog.js";
import { createCodexPlugin, type CodexPluginOptions } from "./codex/plugin.js";

export type BuiltinRegistryOptions = {
  /** claude の実行 file を決める口・対話の実装。catalog は省けば固定の物（`catalogs.claude` で差し替え） */
  claude?: Partial<Omit<ClaudePluginOptions, "catalog">>;
  /** codex の実行 file を決める口など。catalog は省けば固定の物 */
  codex?: Partial<Omit<CodexPluginOptions, "catalog">>;
  /** 固定の catalog の差し替え（host が持つ物。無ければ固定の物） */
  catalogs?: { claude?: ModelCatalog; codex?: ModelCatalog };
  /** JAI の起こし方。host が作った plugin（別の担当が作成中）。省けば載せない */
  jai?: AgentPlugin;
  /** 追加の plugin（test の偽の plugin など。id は組み込みと重ならない事） */
  extra?: readonly AgentPlugin[];
  /** false なら載せない（既定は載せる） */
  include?: { claude?: boolean; codex?: boolean };
};

export function createBuiltinRegistry(opts: BuiltinRegistryOptions = {}): AgentRegistry {
  const list: AgentPlugin[] = [];
  if (opts.include?.claude !== false) list.push(createClaudePlugin({ ...opts.claude, catalog: opts.catalogs?.claude ?? claudeCatalog }));
  if (opts.include?.codex !== false) list.push(createCodexPlugin({ ...opts.codex, catalog: opts.catalogs?.codex ?? codexCatalog }));
  if (opts.jai !== undefined) list.push(opts.jai);
  list.push(...(opts.extra ?? []));
  return createRegistry(list);
}
