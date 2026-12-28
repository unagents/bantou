// The calls of "add a Kuroco agent" (#143): read one registered agent's auth state from the center, and confirm an add
// only after it is authenticated. Reads only: there is no call that authenticates, and none that sends a credential
// (the auth screen is Kuroco's common MCP App).
// The document, the mapping and the gate are in `kuroco-auth-gate.ts` (no import of the app there, so a test can load them).
import { graphql } from "./graphql";
import { confirmAfterKurocoAuth, KUROCO_AGENT_AUTH_QUERY, kurocoAuthAppUnavailable, kurocoAuthViewOf, type KurocoAuthAppOutcome, type KurocoAuthGateResult, type KurocoAuthView, type KurocoAuthWire } from "./kuroco-auth-gate";

/** Read the auth state of a registered agent name. Throws on a center without this query (an older one) or without a Kuroco port. */
export async function fetchKurocoAgentAuth(agentName: string): Promise<KurocoAuthView> {
  return kurocoAuthViewOf((await graphql.request<{ kurocoAgentAuth: KurocoAuthWire }>(KUROCO_AGENT_AUTH_QUERY, { agentName })).kurocoAgentAuth);
}

/**
 * Confirm the add of a registered Kuroco agent only once it is authenticated (a refusal leaves no row).
 * `showAuthApp` is the Host's "show Kuroco's auth App and say how it ended"; without one the Host cannot show it
 * (`host-unavailable` when the agent needs auth).
 */
export function confirmKurocoAgentAdd<T>(agentName: string, confirm: () => Promise<T>, showAuthApp: (view: KurocoAuthView) => Promise<KurocoAuthAppOutcome> = kurocoAuthAppUnavailable): Promise<KurocoAuthGateResult<T>> {
  return confirmAfterKurocoAuth({ read: () => fetchKurocoAgentAuth(agentName), showAuthApp, confirm });
}
