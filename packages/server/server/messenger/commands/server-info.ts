import { PROTOCOL_NAME, SERVER_VERSION_PATTERN, type ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { replyJson } from "../lib/sender-reply";

export async function serverInfo(d: DispatchDeps, _msg: Extract<ServerMessage, { order: "server-info" }>, ctx: SenderInfo): Promise<void> {
  const { sender } = ctx;
  if (!SERVER_VERSION_PATTERN.test(d.serverVersion)) {
    d.log(`server-info に答えられない（版が x.y.z でない）: ${d.serverVersion}`);
    return;
  }
  const body = {
    protocol: PROTOCOL_NAME,
    callType: "status",
    order: "server-info",
    version: d.serverVersion,
    ...(d.maxParallel !== undefined ? { maxParallel: d.maxParallel.state() } : {}),
    ...(d.capabilities !== undefined ? { workerCapabilities: d.capabilities() } : {}),
  };
  await replyJson(d, sender, body, () => d.log(`返信: to=${sender} server-info version=${d.serverVersion}`));
}
