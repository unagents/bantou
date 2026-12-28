import { isValidCapName } from "../../../shared/utils/validators";
import type { DispatchDeps } from "../dispatcher";

/** launch を断る（worker は起こさず、parent-id が読めれば failed の report を返す）。 */
export async function rejectLaunch(d: DispatchDeps, parentId: string, reason: string, detail: string): Promise<void> {
  // parent-id が cap の名前として読める時だけ送る。読めなければ log だけ
  if (!isValidCapName(parentId) || d.sendToCap === undefined) { d.log(`断りの送り先（parent-id）が読めない: reason=${reason}`); return; }
  await d.sendToCap(parentId, { status: "failed", content: `worker を起こさなかった: ${detail}` }).catch((e: unknown) => d.log(`断りの report を送れない: ${e instanceof Error ? e.message : String(e)}`));
}
