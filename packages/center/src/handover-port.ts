import type { AgentDeleteHandover } from "./agent-delete-handover.js";
import type { HandoverPort } from "./named-agents.js";

/** 削除の引き継ぎを、sessions の直列の中で行う間口にする（daemon と test が同じ配線を使う）。移した件数が 1 以上なら直列の中で読み直す。 */
export function createHandoverPort(
  h: AgentDeleteHandover,
  sessions: () => { runHandover<T>(fn: () => Promise<T>, moved: (r: T) => boolean): Promise<T> },
  blocked: () => string | null = () => null,
): HandoverPort {
  const guard = (): void => { const b = blocked(); if (b) throw new Error(`削除の journal で止まっているので削除できない: ${b}`); };
  return {
    assignUnassigned: (id) => sessions().runHandover(() => h.assignUnassigned(id), (r) => r.moved.length > 0),
    estimate: (id) => { guard(); return h.estimate(id); },
    remove: (id, expected) => { guard(); return sessions().runHandover(() => h.remove(id, expected as never), (r) => r.estimate.moves.length > 0); },
  };
}
