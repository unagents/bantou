import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { resumeWorker } from "../lib/worker-resume";

export async function approve(d: DispatchDeps, msg: Extract<ServerMessage, { order: "approve" }>, ctx: SenderInfo): Promise<void> {
  await resumeWorker(d, "approve", msg["session-id"], undefined, ctx.centerName);
}
