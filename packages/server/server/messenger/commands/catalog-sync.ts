import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";

export async function catalogSync(d: DispatchDeps, msg: Extract<ServerMessage, { order: "catalog-sync" }>, ctx: SenderInfo): Promise<void> {
  const { from, centerName } = ctx;
  if (centerName === undefined || d.catalog === undefined) {
    d.log(`catalog-sync を受けない: from=${from}`);
    return;
  }
  await d.catalog.onNotice(centerName, msg);
}
