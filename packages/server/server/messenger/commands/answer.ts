import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { resumeWorker } from "../lib/worker-resume";

export async function answer(d: DispatchDeps, msg: Extract<ServerMessage, { order: "answer" }>, ctx: SenderInfo): Promise<void> {
  await resumeWorker(d, "answer", msg["session-id"], msg.content, ctx.centerName);
}
