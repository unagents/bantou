// 準備側の薄い関数: inspectSource・preparePlugin・listModels を Kuroco に渡すだけ。
// Bantou は manifest を読まず、Kuroco のエラー（KurocoError）を作り直さずそのまま通す。
import { createKuroco } from "@kuroco/runtime";
import type { AvailableVersion, Kuroco, ModelInfo, PluginSource, PrepareRequest, PreparedInfo, PreparedRef } from "@kuroco/contract";
import { buildKurocoOptions, type KurocoHostPolicy } from "./host.ts";

/**
 * 準備の結果。info はシリアライズでき、カタログに載せてよい。
 * ref はこのホスト・この runtime のメモリでだけ使える不透明参照。保存・送信せず、呼び出し元のメモリにだけ置く。
 */
export interface PreparedResult {
  readonly info: PreparedInfo;
  readonly ref: PreparedRef;
}

export interface KurocoPrepareHost {
  inspectSource(source: PluginSource, signal?: AbortSignal): Promise<AvailableVersion[]>;
  preparePlugin(req: PrepareRequest): Promise<PreparedResult>;
  /** 同期。プラグインのコードを実行しない。 */
  listModels(ref: PreparedRef, pluginId: string): ModelInfo[];
}

/** 準備側の窓口を作る。createAgent・start（実行）は含めない（#82 の後続）。 */
export function createKurocoPrepareHost(policy: KurocoHostPolicy, kuroco: Kuroco = createKuroco(buildKurocoOptions(policy))): KurocoPrepareHost {
  return {
    inspectSource: (source, signal) => kuroco.inspectSource(source, signal),
    async preparePlugin(req) { const { info, ref } = await kuroco.preparePlugin(req); return { info, ref }; },
    listModels: (ref, pluginId) => kuroco.listModels(ref, pluginId),
  };
}
