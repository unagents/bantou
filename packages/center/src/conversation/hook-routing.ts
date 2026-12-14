/**
 * hooks の event の行き先（B16）。会話の表示（stream）の session は橋（agent-events.ts）が同じ event を出すので、
 * hooks 由来の event はどこへも流さない（二重の turn-ended・sessionMessage を出さない）。
 * 外部記憶へは、橋の event が agentEvents の購読者（daemon の memoryEvents.onEvents）経由で 1 回だけ入る（R35 M1。
 * hooks からも渡すと 1 turn に user_prompt・assistant_message が 2 件ずつ入る。橋は codex の会話の session も覆う）。
 * TUI の session は今まで通り agentEvents（作業状態・外部記憶 等の購読者）と supervisor へ。
 */
import type { AgentEvent } from "../agents/types.js";

export function routeHookEvents(
  name: string,
  evs: AgentEvent[],
  o: { conversation: boolean; publish: (name: string, evs: AgentEvent[]) => void; note: (name: string, evs: AgentEvent[]) => void },
): void {
  if (o.conversation) return;
  o.publish(name, evs);
  o.note(name, evs);
}
