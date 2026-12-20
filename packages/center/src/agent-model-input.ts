// GraphQL の defaultModelId の補い（古い client 用）。補いはこの 1 か所だけ。保存の層（named-agents）は常に必須のまま。
// 項目そのものが無い（key が無い）時だけ補う。項目が在って null・空文字・catalog に無い値は、補わず保存の層が断る。
import { ModelSelectionError } from "@agent-hand/bantou-agent-runtime";
import { DefaultModelError } from "./named-agents.js";
import { catalogFor } from "./agent-catalogs.js";

/** 作成: 項目が無ければ plugin の推奨（catalog が無い種類は catalog_unavailable）。在れば渡された値のまま（null も）。 */
export function modelForCreate(kind: string, args: Record<string, unknown>): string | null {
  if (Object.prototype.hasOwnProperty.call(args, "defaultModelId")) return args.defaultModelId == null ? null : String(args.defaultModelId);
  const cat = catalogFor(kind);
  if (!cat) throw new DefaultModelError(new ModelSelectionError("catalog_unavailable", `model catalog of ${kind} is unavailable`, kind));
  return cat.recommendedModelId;
}

/** 編集: 項目が無ければ今の値を保つ（未定の行は推奨）。在れば渡された値のまま。null・空は model_required で断る（保存の層の「今の値を保つ」へ落とさない）。 */
export function modelForUpdate(kind: string, current: string | undefined, args: Record<string, unknown>): string {
  if (Object.prototype.hasOwnProperty.call(args, "defaultModelId")) {
    const v = args.defaultModelId;
    if (typeof v !== "string" || !v.trim()) throw new DefaultModelError(new ModelSelectionError("model_required", "model id is required", kind));
    return v;
  }
  if (current) return current;
  const cat = catalogFor(kind);
  if (!cat) throw new DefaultModelError(new ModelSelectionError("catalog_unavailable", `model catalog of ${kind} is unavailable`, kind));
  return cat.recommendedModelId;
}
