/**
 * hooks の event の行き先（B16）。会話の表示（stream）の session は橋（agent-events.ts）が同じ event を出すので、
 * hooks 由来の event を agentEvents に流さず、外部記憶へだけ渡す（二重の turn-ended・sessionMessage を出さない）。
 * TUI の session は今まで通り agentEvents（作業状態・外部記憶 等の購読者）と supervisor へ。
 */
import type { AgentEvent } from "../agents/types.js";

export function routeHookEvents(
  name: string,
  evs: AgentEvent[],
  o: { conversation: boolean; publish: (name: string, evs: AgentEvent[]) => void; memory: (name: string, evs: AgentEvent[]) => void; note: (name: string, evs: AgentEvent[]) => void },
): void {
  if (o.conversation) {
    o.memory(name, evs);
    return;
  }
  o.publish(name, evs);
  o.note(name, evs);
}
