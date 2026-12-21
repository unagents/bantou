// Kuroco（独立フレームワーク）を受ける Center 側の口（external-plugin-catalog「Kurocoとの接続」・#82・#83）。
// 型の名前と形は Kuroco v1 仕様 §2（c62544e）に合わせる。Kuroco の受入前なので、実装は注入する（test は偽、daemon は未受入の口）。
// Bantou は取得・展開・manifest の解析・import を持たない。manifest は読まず、preparePlugin が返す info だけを受ける。
import type { CatalogArtifact, PluginManifestV1, PluginSource } from "@agent-hand/bantou-agent-bridge/contract";

/** createKuroco の戻り値のうち Center が使う分。仕様 §2: inspectSource / preparePlugin / listModels。 */
export interface KurocoPort {
  /** 仕様 §2 inspectSource(source): 版候補のメタデータだけ。採用はしない。 */
  inspectSource(source: PluginSource): Promise<InspectedSource>;
  /** 仕様 §2 preparePlugin({ source, version, target, expectedDigest, signal }) → { info, ref }。 */
  preparePlugin(req: PrepareRequest): Promise<PreparedPlugin>;
  /** 仕様 §2 listModels(ref, pluginId)。モデルは info にも載る。 */
  listModels(ref: PluginRef, pluginId: string): PluginInfo["models"];
}

/** 不透明参照。この host・この runtime でだけ使える。保存しない・共有しない。 */
export type PluginRef = object;

// 【仮定・確定時に直す】Kuroco の受入前に Bantou 側で置いた仮定を、次に明記する。
// - PrepareRequest.pluginId は Kuroco 仕様 §2 に無い拡張（1 配布物に複数 ID のため足した）。確定時に外す・変える。
// - InspectedSource の形（versions: { pluginId, version }[]）は仮定。仕様の戻り値に合わせて確定時に直す。
// - PluginInfo は Bantou の contract（PluginManifestV1・CatalogArtifact）に寄せた仮定。確定時は Kuroco の戻り値から変換する層を置く。
export interface InspectedSource {
  /** 配布元の版の一覧（pluginId ごと）。安定版かの判断・採用は Bantou が決める。 */
  versions: { pluginId: string; version: string }[];
}

export interface PrepareRequest {
  source: PluginSource;
  /** 完全一致の版。 */
  version: string;
  /** この host の対象 ID。 */
  target: string;
  /** 指定すれば必ず照合する（カタログの成果物の SHA-256）。省略時は版一覧のダイジェストを照合する。 */
  expectedDigest?: string;
  /** 【仕様 §2 に無い拡張・確定時に外す／変える】どの plugin の info を欲しいか（1 配布物に複数 ID）。 */
  pluginId: string;
  signal?: AbortSignal;
}

/** カタログ向けの、シリアライズ可能な検証済み情報（manifest の中身ではなく、フレームワークが返す正規化済みの物）。 */
export interface PluginInfo {
  pluginId: string;
  version: string;
  contractVersion: string;
  /** 対象別の成果物 ID と SHA-256。 */
  artifacts: CatalogArtifact[];
  /** 能力（interactive / worker …）。 */
  capabilities: PluginManifestV1["capabilities"];
  /** モデル ID・表示名・既定。 */
  models: PluginManifestV1["models"];
  /** 設定スキーマ（版付き）。 */
  settings: PluginManifestV1["settings"];
}

export interface PreparedPlugin { info: PluginInfo; ref: PluginRef }

export class KurocoError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Kuroco の受入前の口。呼ぶと理由つきで失敗する（Bantou 側で取得を代行しない）。 */
export const kurocoNotAccepted: KurocoPort = {
  async inspectSource() { throw new KurocoError("unavailable", "Kuroco が未受入のため配布元を確認できない"); },
  async preparePlugin() { throw new KurocoError("unavailable", "Kuroco が未受入のため準備できない"); },
  listModels() { return { models: [], defaultModelId: "" }; },
};
