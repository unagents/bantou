import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { resumeWorker } from "../lib/worker-resume";

export async function reject(d: DispatchDeps, msg: Extract<ServerMessage, { order: "reject" }>, ctx: SenderInfo): Promise<void> {
  await resumeWorker(d, "reject", msg["session-id"], undefined, ctx.centerName);
}
