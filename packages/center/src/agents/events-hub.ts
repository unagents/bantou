import type { AgentEvent } from "./types.js";

/**
 * session ごとの AgentEvent の配り先。1 回の通知（claude なら hook 1 件）から出た event の列を、1 つのまとまりとして、
 * 購読した順に配る（購読の順 = 配る順。結果に効く所はこの順を保つ）。本体の各機能は、この列だけを見る。
 */
export type AgentEventListener = (session: string, events: readonly AgentEvent[]) => void;

export interface AgentEventHub {
  subscribe(listener: AgentEventListener): () => void;
  publish(session: string, events: readonly AgentEvent[]): void;
}

export function createAgentEventHub(): AgentEventHub {
  const listeners: AgentEventListener[] = [];
  return {
    subscribe(l) {
      listeners.push(l);
      return () => {
        const i = listeners.indexOf(l);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    publish(session, events) {
      for (const l of [...listeners]) l(session, events);
    },
  };
}
