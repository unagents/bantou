import { startInteractive, type InteractiveDeps } from "../../../../src/plugins/claude/interactive.ts";
import type { AgentHandle, RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";

/**
 * 契約の入口（start は発言を受けない）に合わせた test 用の起動。request.input があれば、start の直後に send する
 * （ready までの send は plugin が待たせる）。
 */
export function startWith(deps: InteractiveDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  const { input, ...rest } = request;
  const h = startInteractive(deps, { ...rest, input: { text: "" } }, signal);
  if (input.text !== "" || (input.attachments?.length ?? 0) > 0) void h.send(input).catch(() => {});
  return h;
}
