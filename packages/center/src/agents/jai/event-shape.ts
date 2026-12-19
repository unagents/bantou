/**
 * JAI の SDK の event（JaiEvent）の形の確かめ。SDK は検査を公開していないので、normalizer が読む項目だけを確かめる。
 *   ok      = 知っている type で、読む項目の型が合っている
 *   unknown = 知らない type（SDK の版が上がって増えた event。読み飛ばす）
 *   invalid = 知っている type だが、読む項目の型が違う（notice を出して読み飛ばす）
 * 読まない項目は確かめない（SDK が項目を足しても通す）。
 */
export type JaiEventShape = "ok" | "unknown" | "invalid";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const optStr = (v: unknown): boolean => v === undefined || typeof v === "string";
const strs = (v: unknown): boolean => Array.isArray(v) && v.every(str);

/** type ごとの、run の項目（runId・seq）以外の確かめ。 */
const CHECKS: Record<string, (e: Record<string, unknown>) => boolean> = {
  "run.started": (e) => strs(e.inputIds),
  "input.delivered": (e) => str(e.inputId),
  "turn.started": (e) => str(e.turnId) && optStr(e.subrunId),
  "text.delta": (e) => str(e.turnId) && str(e.text) && optStr(e.subrunId),
  "tool.requested": (e) => str(e.toolUseID) && str(e.toolName) && optStr(e.subrunId),
  "approval.required": (e) => str(e.toolUseID) && str(e.toolName) && optStr(e.subrunId),
  "tool.started": (e) => str(e.toolUseID) && str(e.toolName) && optStr(e.subrunId),
  "tool.finished": (e) => str(e.toolUseID) && str(e.outcome) && optStr(e.subrunId),
  "subrun.started": (e) => str(e.subrunId) && str(e.role),
  "subrun.finished": (e) => str(e.subrunId) && str(e.role),
  "checkpoint.saved": () => true,
  "run.completed": (e) => str(e.text),
  "run.failed": (e) => strs(e.errors),
  "run.cancelled": () => true,
  "run.limitReached": (e) => str(e.limit),
};

export function jaiEventShape(e: unknown): JaiEventShape {
  if (!isRec(e) || !str(e.type)) return "invalid";
  if (e.type === "query.ready") return str(e.sessionId) ? "ok" : "invalid";
  const check = Object.hasOwn(CHECKS, e.type) ? CHECKS[e.type] : undefined;
  if (!check) return "unknown";
  return str(e.runId) && typeof e.seq === "number" && check(e) ? "ok" : "invalid";
}
