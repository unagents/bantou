// The consents one opened MCP App asks of the user (docs/design/mcp-apps-host.md chapter 6): one is shown at a time.
// The request on screen is never replaced: a later one waits its turn, and an answer goes only to the request whose id it names,
// so a request that arrives just before the press cannot take the consent meant for the one the user read.

export interface McpAppAsk {
  id: number;
  kind: "tool" | "link";
  text: string;
  detail: string;
}

/** Requests that may wait behind the one on screen. One more is refused at once (a View cannot pile them up without end). */
export const MCP_APP_ASK_MAX_WAITING = 8;

export interface McpAppAskQueue {
  /** Resolves when the user answers this very request, or false when it is refused (queue full, or everything refused). */
  request(kind: McpAppAsk["kind"], text: string, detail: string): Promise<boolean>;
  /** Answers the request on screen if `id` is its id. false = that request is not the one on screen (nothing happens). */
  answer(id: number, ok: boolean): boolean;
  /** Refuses the request on screen and all that wait (the app is closed). */
  refuseAll(): void;
}

interface Entry {
  ask: McpAppAsk;
  resolve(ok: boolean): void;
}

/** `onShown` is told the request to put on screen (null = none). */
export function createMcpAppAskQueue(onShown: (ask: McpAppAsk | null) => void): McpAppAskQueue {
  let seq = 0;
  let shown: Entry | null = null;
  const waiting: Entry[] = [];
  const show = (e: Entry | null) => {
    shown = e;
    onShown(e ? e.ask : null);
  };
  return {
    request(kind, text, detail) {
      return new Promise<boolean>((resolve) => {
        const e: Entry = { ask: { id: ++seq, kind, text, detail }, resolve };
        if (!shown) show(e);
        else if (waiting.length < MCP_APP_ASK_MAX_WAITING) waiting.push(e);
        else resolve(false);
      });
    },
    answer(id, ok) {
      const e = shown;
      if (!e || e.ask.id !== id) return false;
      show(waiting.shift() ?? null);
      e.resolve(ok);
      return true;
    },
    refuseAll() {
      const all = [...(shown ? [shown] : []), ...waiting.splice(0)];
      if (shown) show(null);
      for (const e of all) e.resolve(false);
    },
  };
}
