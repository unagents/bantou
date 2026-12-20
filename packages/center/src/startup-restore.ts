import type { AgentDeleteHandover } from "./agent-delete-handover.js";
import type { Logger } from "./log.js";
import type { RemoteManager } from "./remotes.js";
import type { SessionManager } from "./sessions.js";

/**
 * center の起動で記録を読む順は、ここ 1 か所で決める（daemon と test が同じ物を使う）:
 * 1. 止まった削除の続き（session の記録と定義の file を書き換える）と、リモートの控え（session の名前の重なりの判定・一覧の集計が見る）
 * 2. session の記録 → 一覧に並べる（ここまでが「読み込み中」。届いた操作は待つ）
 * 3. 1 つずつ起こす
 * 1 の失敗は理由を残して続ける（journal が壊れている・知らない版なら onBlocked。定義の削除だけ断る）。
 */
export function restoreOnStart(o: {
  sessions: Pick<SessionManager, "restore">;
  handover: Pick<AgentDeleteHandover, "resume">;
  remotes?: Pick<RemoteManager, "restore">;
  onBlocked?: (reason: string) => void;
  log: Logger;
}): Promise<void> {
  const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const resume = async (): Promise<void> => {
    try {
      const r = await o.handover.resume();
      if (r.blocked) {
        o.onBlocked?.(r.blocked);
        o.log(`削除の journal を読めない（定義の削除だけ断る）: ${r.blocked}`);
      }
    } catch (e) {
      o.log(`削除の続きに失敗: ${text(e)}`);
    }
  };
  return o.sessions.restore(async () => {
    await Promise.all([resume(), o.remotes?.restore().catch((e: unknown) => o.log(`remote 記録の復元失敗: ${text(e)}`))]);
  });
}
