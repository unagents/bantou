// Pure part of "add a Kuroco agent" (#143): the gate that lets the add be confirmed only after the agent is authenticated.
// No import of the app, so a test can load it. Provisional contract: the states mirror the center's `kuroco-auth.ts`
// (taken from the unagents/kuroco #23/#24 agreement); replace both when Kuroco fixes its types.
//
// What this screen does NOT do: it has no login form, sends no credential, and never calls `authenticate`.
// The auth screen is Kuroco's common MCP App, shown by the MCP Apps Host (#183). This gate only asks an injected
// `showAuthApp` to show it and to say how it ended, then reads the status again. The row is made by `confirm`, last.

export type KurocoAuthState = "UNKNOWN_AGENT" | "UNSUPPORTED" | "NOT_REQUIRED" | "AUTHENTICATED" | "UNCONFIGURED" | "EXPIRED" | "INVALID" | "BAD_CONTRACT" | "STATUS_FAILED";
export type KurocoAuthMethodKind = "form" | "oauth" | "deviceCode";

/** What the center says about one registered agent name (no form field, URL, code or secret is in it). */
export interface KurocoAuthView {
  agentName: string;
  state: KurocoAuthState;
  methods: { kind: KurocoAuthMethodKind; id: string; label: string }[];
  /** The add may be confirmed (NOT_REQUIRED, AUTHENTICATED). */
  confirmable: boolean;
  /** The auth screen is to be shown (UNCONFIGURED, EXPIRED, INVALID). */
  needsAuth: boolean;
}

/** The read the center answers (`kurocoAgentAuth`). */
export const KUROCO_AGENT_AUTH_QUERY = `query KurocoAgentAuth($agentName: String!) { kurocoAgentAuth(agentName: $agentName) { agentName state methods { kind id label } confirmable needsAuth } }`;

/** The answer as it comes: the method kinds are the center's enum names (FORM, OAUTH, DEVICE_CODE). */
export type KurocoAuthWire = Omit<KurocoAuthView, "methods"> & { methods: { kind: string; id: string; label: string }[] };

const KIND_OF_WIRE: Record<string, KurocoAuthMethodKind> = { FORM: "form", OAUTH: "oauth", DEVICE_CODE: "deviceCode" };

/** The wire answer as the gate's view. A method kind this screen does not know is dropped (Kuroco's App shows the methods, not this screen). */
export const kurocoAuthViewOf = (w: KurocoAuthWire): KurocoAuthView => ({
  agentName: w.agentName,
  state: w.state,
  methods: w.methods.flatMap((m) => {
    const kind = Object.hasOwn(KIND_OF_WIRE, m.kind) ? KIND_OF_WIRE[m.kind] : undefined;
    return kind ? [{ kind, id: m.id, label: m.label }] : [];
  }),
  confirmable: w.confirmable,
  needsAuth: w.needsAuth,
});

/**
 * How the auth screen ended.
 * - `completed`: the App said it is done (the status is read again; this alone does not confirm the add)
 * - `cancelled`: the user closed it
 * - `unavailable`: the Host cannot show it here (no in-process entry yet, no sandbox on this platform)
 */
export type KurocoAuthAppOutcome = "completed" | "cancelled" | "unavailable";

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

export type KurocoAuthGateRefusal = "unknown-agent" | "unsupported" | "bad-contract" | "status-failed" | "cancelled" | "host-unavailable" | "not-authenticated";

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
    case "host-unavailable": return "この画面では認証の画面を出せません";
    case "not-authenticated": return "認証が済んでいません（エージェントは追加していません）";
  }
}
