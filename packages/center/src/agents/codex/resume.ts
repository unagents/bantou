/** 続きの起動（codex resume）ができるかの確かめ。会話の記録の file が在るかだけを見る（本文は読まない）。 */
import { findRollout } from "./rollout-file.js";

/**
 * id が在れば、その会話の記録が在るか。id が無い時は false（会話の id が分からない時は新しい会話で起こす。同じ作業 dir の別の会話を取り違えない）。
 */
export async function codexCanResume(input: { cwd: string; sessionsDir: string; conversationId?: string; now?: number }): Promise<boolean> {
  if (input.conversationId === undefined) return false;
  return (await findRollout(input.sessionsDir, input.conversationId, input.now ?? Date.now(), true)) !== null;
}
