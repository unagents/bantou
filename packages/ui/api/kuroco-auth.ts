// The call of "add a Kuroco agent" (#143): read one registered agent's auth state from the center. A read only: there is no
// call that authenticates, and none that sends a credential (the auth screen is Kuroco's common MCP App).
// The document and the mapping are in `kuroco-auth-gate.ts` (no import of the app there, so a test can load them).
import { graphql } from "./graphql";
import { KUROCO_AGENT_AUTH_QUERY, kurocoAuthViewOf, type KurocoAuthView, type KurocoAuthWire } from "./kuroco-auth-gate";

/** Read the auth state of a registered agent name. Throws on a center without this query (an older one) or without a Kuroco port. */
export async function fetchKurocoAgentAuth(agentName: string): Promise<KurocoAuthView> {
  return kurocoAuthViewOf((await graphql.request<{ kurocoAgentAuth: KurocoAuthWire }>(KUROCO_AGENT_AUTH_QUERY, { agentName })).kurocoAgentAuth);
}
