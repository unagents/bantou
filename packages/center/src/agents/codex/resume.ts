/** 続きの起動（codex resume）ができるかの確かめ。会話の記録の file が在るかだけを見る（本文は読まない）。 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { findRollout, readFirstLine } from "./rollout-file.js";

/** id が無い時（`resume --last`）に、新しい順に先頭の行を見る file の上限。 */
export const LAST_SCAN_FILES = 200;

const sub = async (dir: string): Promise<string[]> => {
  try {
    return (await readdir(dir)).sort().reverse();
  } catch {
    return [];
  }
};

/**
 * id が在れば、その会話の記録が在るか。無ければ、その dir（cwd）で動かした会話の記録が（新しい方から LAST_SCAN_FILES 件の中に）在るか。
 * codex の `resume --last` は cwd で絞る（実測）。subagent の記録は数えない。
 */
export async function codexCanResume(input: { cwd: string; sessionsDir: string; conversationId?: string; now?: number }): Promise<boolean> {
  if (input.conversationId !== undefined) return (await findRollout(input.sessionsDir, input.conversationId, input.now ?? Date.now(), true)) !== null;
  let seen = 0;
  for (const y of await sub(input.sessionsDir))
    for (const m of await sub(join(input.sessionsDir, y)))
      for (const d of await sub(join(input.sessionsDir, y, m)))
        for (const f of await sub(join(input.sessionsDir, y, m, d))) {
          if (!f.startsWith("rollout-") || !f.endsWith(".jsonl")) continue;
          if (++seen > LAST_SCAN_FILES) return false;
          const first = await readFirstLine(join(input.sessionsDir, y, m, d, f));
          try {
            const p = (JSON.parse(first ?? "null") as { payload?: { cwd?: unknown; thread_source?: unknown } } | null)?.payload;
            if (p && p.cwd === input.cwd && p.thread_source !== "subagent") return true;
          } catch {
            // 壊れた先頭の行は数えない
          }
        }
  return false;
}
