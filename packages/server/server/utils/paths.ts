import { join } from "node:path";

/**
 * 置き場（<workspace> の下）:
 *   <cap の名前>/                 cap の path（cap の名前 = launch の parent-id）
 *   <cap の名前>/<worker の id>/   worker の dir（claude の cwd。server はこの中に何も置かない）
 *   <cap の名前>/state.json       その cap の worker の記録（server が書く・読む。1 cap に 1 file）
 *   <cap の名前>/jsonl/           claude の出力（worker の id ごとに 1 file）
 */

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

/** cap の path。名前が不正なら投げる。 */
export function capDir(workspace: string, capName: string): string {
  if (!isValidCapName(capName)) throw new Error(`cap の名前が不正: ${capName}`);
  return join(workspace, capName);
}

/** worker の dir（<workspace>/<cap の名前>/<worker の id>/）。名前・id が不正なら投げる。 */
export function workerDir(workspace: string, capName: string, id: string): string {
  if (!isValidWorkerId(id)) throw new Error(`worker_id が不正: ${id}`);
  return join(capDir(workspace, capName), id);
}

/** Claude 以外の plugin の worker の記録の file。前の版の server は読まず・書き直さない（state.json に混ぜると、前の版が弾いて次の書き込みで消す）。 */
export function capPluginStateFile(cap: string): string {
  return join(cap, "plugin-state.json");
}

/** cap の state.json（その cap の worker の記録を並べる）。 */
export function capStateFile(cap: string): string {
  return join(cap, "state.json");
}

/** cap の jsonl/（claude の出力の置き場）。 */
export function jsonlDir(cap: string): string {
  return join(cap, "jsonl");
}

/** worker の claude の出力（<cap の path>/jsonl/<worker の id>.jsonl）。起こし直しでも同じ file に追記する。 */
export function jsonlFile(cap: string, workerId: string): string {
  if (!isValidWorkerId(workerId)) throw new Error(`worker_id が不正: ${workerId}`);
  return join(jsonlDir(cap), `${workerId}.jsonl`);
}

/** 実行ログのディレクトリ（worker の dir の下）。worker の起動では作らない（MCP の定義と指示文は起動の引数で渡す）。 */
export function runLogDir(dir: string): string {
  return join(dir, "logs");
}

/** worker の dir の直下で、bash の rm が消さないもの（worktree の root の .git。cap の origin の中の記録を指す file）。 */
export const KEEP_ENTRIES: readonly string[] = [".git"];
