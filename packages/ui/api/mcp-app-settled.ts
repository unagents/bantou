// The end of an MCP App that a parent opened and waits for (#183): one notice per open request, requestId and outcome only.
// Pure: no import, so a test can load it without the `~` alias (Nuxt / Tauri). No IPC entry and no package export is added.
//
// The adapter object has no callback toward the Host. The end comes back in the result of callTool:
//   structuredContent { state: "done", ... }                      -> completed
//   structuredContent { state: "failed", error: { code, ... } }   -> cancelled when code is "auth_cancelled", else failed
//   state "interaction" / "pending", no state, or anything else  -> not an end
// Only structuredContent.state and error.code are read. `_meta`, content, status, the arguments and the error text are
// never read and never put in the notice. The Host keeps no attempt state and does not retry.
//
// The caller's side has 4 values (checked against KurocoAuthAppOutcome of packages/ui/api/kuroco-auth-gate.ts at
// e993287a, PR #233; that file is not on this branch, so the type is written here and not imported):
//   completed / cancelled / failed / unavailable
// `unavailable` means the App was NOT shown; it is decided before the open and no end of a shown App maps to it.
// `completed` only says the dialog ended; the caller reads the status again to learn whether it authenticated.

/** The adapter object of an MCP App: what the Host calls. `callTool` answers a CallToolResult. */
export interface McpAppAdapter {
  callTool(name: string, args?: unknown): Promise<unknown>;
  close(): Promise<void>;
}

export interface McpAppOpenRequest { requestId: string }

/** `closed` is the Host's own outcome: the App was closed while the open request was pending. */
export type McpAppSettledOutcome = "completed" | "cancelled" | "failed" | "closed";

export interface McpAppSettled { requestId: string; outcome: McpAppSettledOutcome }

export type McpAppAuthOutcome = "completed" | "cancelled" | "failed" | "unavailable";

export const MCP_APP_AUTH_CANCELLED = "auth_cancelled";

/** What the caller is told: closed is cancelled, failed stays failed, never unavailable. */
export function mcpAppAuthOutcomeOf(outcome: McpAppSettledOutcome): McpAppAuthOutcome {
  if (outcome === "completed") return "completed";
  if (outcome === "cancelled" || outcome === "closed") return "cancelled";
  return "failed";
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The outcome a tool result stands for, or null when it is not an end. Reads structuredContent only. */
export function mcpAppOutcomeOfResult(result: unknown): Exclude<McpAppSettledOutcome, "closed"> | null {
  if (!isRecord(result) || !isRecord(result.structuredContent)) return null;
  const sc = result.structuredContent;
  if (sc.state === "done") return "completed";
  if (sc.state === "failed") return isRecord(sc.error) && sc.error.code === MCP_APP_AUTH_CANCELLED ? "cancelled" : "failed";
  return null;
}

export function createMcpAppSettledTracker(emit: (s: McpAppSettled) => void) {
  let current: McpAppOpenRequest | null = null;
  // Exactly one notice per open request: an answer that arrives after the request settled is dropped.
  const settle = (req: McpAppOpenRequest, outcome: McpAppSettledOutcome) => {
    if (current !== req) return;
    current = null;
    emit({ requestId: req.requestId, outcome });
  };
  return {
    get pending() {
      return current !== null;
    },
    open(req: McpAppOpenRequest): void {
      if (current) throw new Error("a request is already pending");
      current = req;
    },
    /** Forwards one tool call of the App. The result goes back unchanged; only its state is looked at. */
    async call(adapter: McpAppAdapter, name: string, args?: unknown): Promise<unknown> {
      const req = current;
      let r: unknown;
      try {
        r = await adapter.callTool(name, args);
      } catch (e) {
        // A throw ends the open request as failed, once. The error text stays out of the notice. No retry.
        if (req) settle(req, "failed");
        throw e;
      }
      const outcome = mcpAppOutcomeOfResult(r);
      if (req && outcome) settle(req, outcome);
      return r;
    },
    async close(adapter: McpAppAdapter): Promise<void> {
      const req = current;
      if (req) settle(req, "closed");
      await adapter.close();
    },
  };
}

/** What the shown App (the View) and the user can do with the open request. */
export interface McpAppAuthSession {
  requestId: string;
  call(name: string, args?: unknown): Promise<unknown>;
  close(): Promise<void>;
}

export interface McpAppAuthEntryOptions {
  /** The adapter object, or null when the Host cannot show the App here. */
  host: McpAppAdapter | null;
  /** The id of the parent's open request (not the adapter's interaction id). */
  nextRequestId(): string;
  /** Called once per show, when the App is shown. */
  onShown(session: McpAppAuthSession): void;
}

/** Makes the caller's `showAuthApp`: no host is `unavailable` before any open; else one open request, resolved once. */
export function createMcpAppAuthEntry(opts: McpAppAuthEntryOptions) {
  return async function showAuthApp(): Promise<McpAppAuthOutcome> {
    const host = opts.host;
    if (!host) return "unavailable";
    return new Promise<McpAppAuthOutcome>((resolve) => {
      const requestId = opts.nextRequestId();
      const tracker = createMcpAppSettledTracker((s) => {
        if (s.requestId === requestId) resolve(mcpAppAuthOutcomeOf(s.outcome));
      });
      tracker.open({ requestId });
      opts.onShown({
        requestId,
        call: (name, args) => tracker.call(host, name, args),
        close: () => tracker.close(host),
      });
    });
  };
}
