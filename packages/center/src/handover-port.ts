import type { AgentDeleteHandover } from "./agent-delete-handover.js";
import type { HandoverPort } from "./named-agents.js";

/** 削除の引き継ぎを、sessions の直列の中で行う間口にする（daemon と test が同じ配線を使う）。 */
export function createHandoverPort(
  h: AgentDeleteHandover,
  sessions: () => { runHandover<T>(fn: () => Promise<T>): Promise<T>; whenLoaded?(): Promise<void> },
  blocked: () => string | null = () => null,
): HandoverPort {
  const guard = (): void => { const b = blocked(); if (b) throw new Error(`削除の journal で止まっているので削除できない: ${b}`); };
  const ready = async (): Promise<void> => { await sessions().whenLoaded?.(); };
  return {
    ready,
    assignUnassigned: (id) => sessions().runHandover(() => h.assignUnassigned(id)),
    estimate: async (id) => { await ready(); guard(); return h.estimate(id); },
    removing: (id) => h.removing(id),
    remove: async (id, expected) => { await ready(); guard(); return sessions().runHandover(() => h.remove(id, expected as never)); },
  };
}
