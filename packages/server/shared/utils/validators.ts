import { MAX_PARALLEL_LIMIT } from "./defaults";

/** session.maxParallel に置ける値か（1〜32 の整数）。 */
export function isValidMaxParallel(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_PARALLEL_LIMIT;
}

/** 名前の形（英数字・`_`・`-` だけ）。worker の id と cap の名前に使う（`/`・`..` を path にしない）。 */
export const NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

/** worker の id。worker の dir の名前になる（server が作る）。 */
export const WORKER_ID_PATTERN = NAME_PATTERN;

export function isValidWorkerId(v: unknown): v is string {
  return typeof v === "string" && WORKER_ID_PATTERN.test(v);
}

/** cap の名前（launch の parent-id）。cap の path の名前になる。 */
export function isValidCapName(v: unknown): v is string {
  return typeof v === "string" && NAME_PATTERN.test(v);
}
