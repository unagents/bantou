import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";

export async function catalogResponse(d: DispatchDeps, msg: Extract<ServerMessage, { order: "catalog-response" }>, ctx: SenderInfo): Promise<void> {
  const { from, centerName } = ctx;
  if (centerName === undefined || d.catalog === undefined) {
    d.log(`catalog-response を受けない: from=${from}`);
    return;
  }
  await d.catalog.onResponse(centerName, msg);
}
