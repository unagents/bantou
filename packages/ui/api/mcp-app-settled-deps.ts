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
