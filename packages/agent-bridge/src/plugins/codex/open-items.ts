/** 終わりの知らせの来ていない tool_call・task を覚え、run が終わる時・起こし直す時に閉じる（契約の plugin の責任。対話と worker で共通）。 */
import type { RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";

export function createOpenItems(push: (e: RuntimeEvent) => void): { track(e: RuntimeEvent): void; close(): void } {
  const tools = new Set<string>();
  const tasks = new Set<string>();
  return {
    track(e) {
      if (e.kind === "tool_call") tools.add(e.toolUseId);
      else if (e.kind === "tool_result") tools.delete(e.toolUseId);
      else if (e.kind === "task") {
        if (e.phase === "notification") tasks.delete(e.taskId);
        else tasks.add(e.taskId);
      }
    },
    close() {
      for (const id of tools) push({ kind: "tool_result", toolUseId: id, content: "", isError: true, outcome: "interrupted" });
      for (const id of tasks) push({ kind: "task", taskId: id, phase: "notification", taskStatus: "stopped" });
      tools.clear();
      tasks.clear();
    },
  };
}
