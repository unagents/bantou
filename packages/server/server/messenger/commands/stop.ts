import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";

export async function stop(d: DispatchDeps, msg: Extract<ServerMessage, { order: "stop" }>): Promise<void> {
  const r = d.queue.stop(msg["parent-id"]);
  d.log(`停止: parent-id=${msg["parent-id"]} running=${r.running} queued=${r.queued}`);
}
