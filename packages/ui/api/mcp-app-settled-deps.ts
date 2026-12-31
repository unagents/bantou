// Puts the settled tracker (mcp-app-settled.ts, #183) between the Host and its two deps, callTool and close.
// Internal: imported by the Panel with a relative path. No IPC entry and no package export is added.
//
// Only a request opened for a parent (requestId given) is tracked. Without a requestId the deps go back as they are,
// so a normal Run and the Apps of other sessions are never observed.
// The transport answer is { status, result }: the tracker is given `result` (the CallToolResult), never the wrapper.
//   status is not "OK", or callTool throws -> failed, once. The answer (or the throw) goes back to the Host unchanged.
//   status "OK"                            -> structuredContent.state of the result decides (no state: not an end).
// The notice carries requestId and outcome only.
import { createMcpAppSettledTracker, type McpAppSettled } from "./mcp-app-settled";

export interface McpAppCallAnswer { status: string; result: unknown }

export interface McpAppSettledDeps<A extends unknown[], R extends McpAppCallAnswer, C> {
  callTool: (...a: A) => Promise<R>;
  close: (appSessionId: string) => Promise<C>;
}

export function withMcpAppSettled<A extends unknown[], R extends McpAppCallAnswer, C>(
  deps: McpAppSettledDeps<A, R, C>,
  requestId: string | null | undefined,
  emit: (s: McpAppSettled) => void,
): McpAppSettledDeps<A, R, C> {
  if (!requestId) return { callTool: deps.callTool, close: deps.close };
  const tracker = createMcpAppSettledTracker(emit);
  tracker.open({ requestId });
  // Thrown inside the tracker only, to make a not-OK answer end the request as failed; never leaves this file.
  const NOT_OK = Symbol("mcp app answer not ok");
  return {
    async callTool(...a: A): Promise<R> {
      let answer: R | undefined;
      try {
        await tracker.call(
          {
            callTool: async () => {
              const r = await deps.callTool(...a);
              answer = r;
              if (r.status !== "OK") throw NOT_OK;
              return r.result;
            },
            close: async () => {},
          },
          "",
        );
      } catch (e) {
        if (e !== NOT_OK) throw e;
      }
      return answer as R;
    },
    async close(appSessionId: string): Promise<C> {
      let out: C | undefined;
      await tracker.close({
        callTool: async () => null,
        close: async () => {
          out = await deps.close(appSessionId);
        },
      });
      return out as C;
    },
  };
}

// One end per auth request, for the Panel. `begin(asked, emit)` is called once per opened App:
//   requestId: the id to observe, read once at the start; null when there is none or when this id already opened an App here.
//   repeat:    true when this id already opened an App here: the Panel then opens nothing and leaves the first App as it is.
//   settle:    passes the first notice of this open to emit and drops the later ones.
//   fail:      ends the request as failed (a throw before or after the tracker exists); nothing without a requestId.
// Only the newest `kept` ids are remembered, so the memory does not grow for the life of the Panel.
export function createMcpAppAuthOnce(kept = 32) {
  const used = new Set<string>();
  return (asked: string | null | undefined, emit: (s: McpAppSettled) => void) => {
    // The same id again: the caller starts nothing (no second try of one request, observed or not).
    const repeat = !!asked && used.has(asked);
    const requestId = asked && !repeat ? asked : null;
    if (requestId) {
      used.add(requestId);
      // A Set keeps insertion order: the first value is the oldest id.
      if (used.size > kept) used.delete(used.values().next().value as string);
    }
    let ended = false;
    const settle = (s: McpAppSettled) => {
      if (ended) return;
      ended = true;
      emit(s);
    };
    const fail = () => {
      if (requestId) settle({ requestId, outcome: "failed" });
    };
    return { requestId, repeat, settle, fail };
  };
}
