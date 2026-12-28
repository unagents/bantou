// Pure part of "add a Kuroco agent" (#143): the gate that lets the add be confirmed only after the agent is authenticated.
// No import of the app, so a test can load it. The states and method types mirror the center's `kuroco-auth.ts`, which copies
// Kuroco's contract candidate (unagents/kuroco PR #27, commit c95433a3e1e52b7366859b15a72dbe4fbd66514a); both go when a Kuroco with auth is pinned.
//
// What this screen does NOT do: it has no login form, sends no credential, and never calls `authenticate`.
// The auth screen is Kuroco's common MCP App, shown by the MCP Apps Host (#183). This gate only asks an injected
// `showAuthApp` to show it and to say how it ended, then reads the status again. The row is made by `confirm`, last.

export type KurocoAuthState = "UNKNOWN_AGENT" | "UNSUPPORTED" | "NOT_REQUIRED" | "AUTHENTICATED" | "UNCONFIGURED" | "EXPIRED" | "INVALID" | "BAD_CONTRACT" | "STATUS_FAILED";
export type KurocoAuthMethodType = "form" | "oauth" | "deviceCode";

/** What the center says about one registered agent name (no form field, URL, code or secret is in it). */
export interface KurocoAuthView {
  agentName: string;
  state: KurocoAuthState;
  /** Declared methods, in order. Empty when nothing is declared, when it cannot be read, and when no auth is needed. */
  methods: { type: KurocoAuthMethodType; id: string; label: string }[];
  /** The method the state is about (when the plugin says). */
  method: string | null;
  /** When the credential expires (UTC ISO 8601; when the plugin says). */
  expiresAt: string | null;
  /** The plugin's non-secret line for the user (when it gives one). */
  detail: string | null;
  /** The add may be confirmed (NOT_REQUIRED, AUTHENTICATED). */
  confirmable: boolean;
  /** The auth screen is to be shown (UNCONFIGURED, EXPIRED, INVALID). */
  needsAuth: boolean;
}

/** The read the center answers (`kurocoAgentAuth`). */
export const KUROCO_AGENT_AUTH_QUERY = `query KurocoAgentAuth($agentName: String!) { kurocoAgentAuth(agentName: $agentName) { agentName state methods { type id label } method expiresAt detail confirmable needsAuth } }`;

/** The answer as it comes: the method types are the center's enum names (FORM, OAUTH, DEVICE_CODE). */
export type KurocoAuthWire = Omit<KurocoAuthView, "methods" | "method" | "expiresAt" | "detail"> & { methods: { type: string; id: string; label: string }[]; method?: string | null; expiresAt?: string | null; detail?: string | null };

const TYPE_OF_WIRE: Record<string, KurocoAuthMethodType> = { FORM: "form", OAUTH: "oauth", DEVICE_CODE: "deviceCode" };

/** The wire answer as the gate's view. A method type this screen does not know is dropped (Kuroco's App shows the methods, not this screen). */
export const kurocoAuthViewOf = (w: KurocoAuthWire): KurocoAuthView => ({
  agentName: w.agentName,
  state: w.state,
  methods: w.methods.flatMap((m) => {
    const type = Object.hasOwn(TYPE_OF_WIRE, m.type) ? TYPE_OF_WIRE[m.type] : undefined;
    return type ? [{ type, id: m.id, label: m.label }] : [];
  }),
  method: w.method ?? null,
  expiresAt: w.expiresAt ?? null,
  detail: w.detail ?? null,
  confirmable: w.confirmable,
  needsAuth: w.needsAuth,
});

/**
 * How the auth screen ended.
 * - `completed`: the App said it is done (the status is read again; this alone does not confirm the add)
 * - `cancelled`: the user closed it
 * - `failed`: the App was shown and ended in a failure (the plugin's auth failed, or the Host's call threw). Not `unavailable`:
 *   the user did see it. The status is not read again, and the add is not confirmed
 * - `unavailable`: the Host cannot show it here, found out before anything was shown (no in-process entry yet, no sandbox on this platform)
 */
export type KurocoAuthAppOutcome = "completed" | "cancelled" | "failed" | "unavailable";

export interface KurocoAuthGateDeps<T> {
  /** Read the agent's auth state from the center. Called once, and once more after the auth screen completed. */
  read(): Promise<KurocoAuthView>;
  /** Show Kuroco's auth App for this agent and wait for its end. Called at most once. */
  showAuthApp(view: KurocoAuthView): Promise<KurocoAuthAppOutcome>;
  /** Make the row. Called at most once, and only when the last read said `confirmable`. */
  confirm(): Promise<T>;
}

/**
 * The `showAuthApp` of a screen whose Host cannot show Kuroco's auth App: it shows nothing and says `unavailable`,
 * so the gate refuses with `host-unavailable` and no row is made. This is the default until the MCP Apps Host (#183)
 * has an entry for an App that the SDK serves in-process and tells its caller how the App ended.
 */
export const kurocoAuthAppUnavailable = async (): Promise<KurocoAuthAppOutcome> => "unavailable";

export type KurocoAuthGateRefusal = "unknown-agent" | "unsupported" | "bad-contract" | "status-failed" | "cancelled" | "auth-failed" | "host-unavailable" | "not-authenticated";

export type KurocoAuthGateResult<T> =
  | { ok: true; value: T; /** The auth screen was shown on the way. */ authShown: boolean }
  | { ok: false; reason: KurocoAuthGateRefusal; state: KurocoAuthState; authShown: boolean };

const STOP: Partial<Record<KurocoAuthState, KurocoAuthGateRefusal>> = {
  UNKNOWN_AGENT: "unknown-agent",
  UNSUPPORTED: "unsupported",
  BAD_CONTRACT: "bad-contract",
  STATUS_FAILED: "status-failed",
};

/**
 * Confirm the add only once the agent is authenticated; a refusal leaves no row (`confirm` is not called).
 * An error from `read`, `showAuthApp` or `confirm` is thrown to the caller as it is; `confirm` is never called after one.
 */
export async function confirmAfterKurocoAuth<T>(deps: KurocoAuthGateDeps<T>): Promise<KurocoAuthGateResult<T>> {
  const first = await deps.read();
  if (first.confirmable) return { ok: true, value: await deps.confirm(), authShown: false };
  const stop = STOP[first.state];
  if (stop || !first.needsAuth) return { ok: false, reason: stop ?? "not-authenticated", state: first.state, authShown: false };

  const outcome = await deps.showAuthApp(first);
  if (outcome === "unavailable") return { ok: false, reason: "host-unavailable", state: first.state, authShown: false };
  if (outcome === "cancelled") return { ok: false, reason: "cancelled", state: first.state, authShown: true };
  if (outcome === "failed") return { ok: false, reason: "auth-failed", state: first.state, authShown: true };

  const after = await deps.read();
  if (after.confirmable) return { ok: true, value: await deps.confirm(), authShown: true };
  return { ok: false, reason: STOP[after.state] ?? "not-authenticated", state: after.state, authShown: true };
}

/** The line the add screen shows for a refusal (fixed text; nothing from the plugin). */
export function kurocoAuthRefusalText(reason: KurocoAuthGateRefusal): string {
  switch (reason) {
    case "unknown-agent": return "このエージェントは登録されていません";
    case "unsupported": return "このエージェントは認証の契約に未対応です";
    case "bad-contract": return "このエージェントの認証の宣言を読めません";
    case "status-failed": return "認証の状態を確かめられません";
    case "cancelled": return "認証を中止しました（エージェントは追加していません）";
    case "auth-failed": return "認証に失敗しました（エージェントは追加していません）";
    case "host-unavailable": return "この画面では認証の画面を出せません";
    case "not-authenticated": return "認証が済んでいません（エージェントは追加していません）";
  }
}
