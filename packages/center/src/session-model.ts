// session のモデルの決まり（Issue #13）。id → value の解決と、一覧に無い・別の種類・知らない物を断る所は、ここ 1 か所。
import type { ModelSelectionErrorCode } from "@agent-hand/bantou-agent-bridge/runtime";
import { MODEL_MAX_LENGTH } from "@agent-hand/bantou-agent-bridge/runtime";
import { catalogFor } from "./agent-catalogs.js";
import { agentKinds } from "./named-agents.js";

/** 断る理由の種類（code）と、分かる文。モデルを別の物に替えない。 */
export class SessionModelError extends Error {
  readonly code: ModelSelectionErrorCode | "unknown_agent";
  constructor(code: SessionModelError["code"], message: string) {
    super(message);
    this.name = "SessionModelError";
    this.code = code;
  }
}

export interface ResolvedModel {
  /** 一覧の id。一覧が無い種類・旧い記録専用の値は value と同じ。 */
  id: string;
  /** 起動の引数に載る値。 */
  value: string;
  label: string | null;
  /** この版の一覧に在るか。一覧を取れない時は null（分からない）。 */
  listed: boolean | null;
}

/**
 * 明示・定義の既定の id を検査して解決する。
 * - 一覧に在る → その id の value
 * - 別の種類の一覧に在る → wrong_plugin / どの一覧にも無い → unknown_model（一覧が在る種類）
 * - 一覧が無い種類 → 値のまま通す（CLI に判定させる。Issue #4）
 */
export function resolveExplicit(kind: string, id: string): ResolvedModel {
  const cat = catalogFor(kind);
  if (!cat) return { id, value: id, label: null, listed: null };
  const m = cat.models.find((x) => x.id === id) ?? cat.models.find((x) => x.value === id);
  if (m) return { id: m.id, value: m.value, label: m.label, listed: true };
  for (const k of agentKinds()) {
    if (k === kind) continue;
    if (catalogFor(k)?.models.some((x) => x.id === id || x.value === id)) throw new SessionModelError("wrong_plugin", `モデル ${id} は ${kind} の物ではない（${k} の一覧に在る）`);
  }
  throw new SessionModelError("unknown_model", `モデル ${id} は ${kind} の一覧に無い`);
}

/** 保存済みの値（記録）の見え方。一覧に無くても記録は残し、listed=false を返す。 */
export function describeStored(kind: string, id: string | null | undefined, value: string | null | undefined): ResolvedModel | null {
  const key = id || value;
  if (!key) return null;
  const cat = catalogFor(kind);
  if (!cat) return { id: key, value: value || key, label: null, listed: null };
  const m = cat.models.find((x) => x.id === key) ?? cat.models.find((x) => x.value === (value || key));
  return m ? { id: m.id, value: m.value, label: m.label, listed: true } : { id: key, value: value || key, label: null, listed: false };
}

/**
 * 起動の前の検査: 起動の値（agentConfig.model）が記録に在れば、一覧に無くても今までの値で起動する（旧記録の保全。可否は provider が判定する。Issue #4・決め D115）。
 * 断るのは、起動の値がどこにも無く id だけが一覧に無い時（何を起動するか決められない）。新しく一覧に無い物を選ぶ操作は resolveExplicit が断る。
 */
export function launchRefusal(kind: string, id: string | null | undefined, value: string | null | undefined): string | null {
  if (typeof value === "string" && value !== "") {
    // 値の形が壊れている物は、提供元に渡さず理由つきで断る（引数の形・制御文字・長すぎ・空白だけ）
    const broken = value.trim() === "" || value.startsWith("-") || /[\u0000-\u001f\u007f\u2028\u2029\u0085]/.test(value) || value.length > MODEL_MAX_LENGTH;
    if (!broken) return null;
    const shown = value.replace(/[\u0000-\u001f\u007f\u2028\u2029\u0085]/g, "").slice(0, 40);
    return `記録のモデルの値が壊れている（${shown}）。session の設定でモデルを選び直す`;
  }
  if (!id) return null;
  const d = describeStored(kind, id, value);
  return d && d.listed === false ? `モデル ${id} は今の ${kind} の一覧に無いので起動しない。session の設定でモデルを選び直す` : null;
}

/**
 * 起動の固定の、定義に依らない部分（公開版の記録の正規化。純粋）。modelId と値が食い違う / 値だけ在って一覧に在る時、値を正として id を引き直し「このセッションだけの指定」の印を付ける。
 * 一覧に無い値なら id を外して値を残す。変えたら true。sessions の起動の固定と、引き継ぎの「利用者が選んだか」の比べが同じ規則を使う。
 */
export function pinStoredModel(kind: string, r: { modelId?: string; modelOverride?: true; agentConfig?: Record<string, unknown> }): boolean {
  const val = typeof r.agentConfig?.model === "string" && r.agentConfig.model !== "" ? r.agentConfig.model : undefined;
  if (val === undefined) return false;
  if (r.modelId) {
    const d = describeStored(kind, r.modelId, null);
    if (d && d.value === val) return false;
    const f = describeStored(kind, null, val);
    if (f && f.listed) r.modelId = f.id;
    else delete r.modelId;
    r.modelOverride = true;
    return true;
  }
  const f = describeStored(kind, null, val);
  if (f?.listed) { r.modelId = f.id; r.modelOverride = true; return true; }
  return false;
}
