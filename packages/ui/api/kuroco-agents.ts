// The calls of "add a registered Kuroco agent" (#237): the saved Kuroco agents of the center (#238) and the add itself.
// The documents and the flow are in `kuroco-agent-add.ts` (no import of the app there, so a test can load them).
import { agentPluginApi } from "./agent-plugins";
import { graphql } from "./graphql";
import { fetchKurocoAgentAuth } from "./kuroco-auth";
import { addKurocoAgent, CREATE_KUROCO_AGENT_MUTATION, KUROCO_AGENTS_QUERY, kurocoCandidates, REMOVE_KUROCO_AGENT_MUTATION, type KurocoAddResult, type KurocoCandidate, type KurocoSavedAgent } from "./kuroco-agent-add";
import type { KurocoAuthAppOutcome, KurocoAuthView } from "./kuroco-auth-gate";

/** The saved Kuroco agents. Throws on a center without them (an older one). */
export async function fetchKurocoAgents(): Promise<KurocoSavedAgent[]> {
  return (await graphql.request<{ kurocoAgents: KurocoSavedAgent[] }>(KUROCO_AGENTS_QUERY)).kurocoAgents;
}

/** Save one (the center's auth gate decides; a refusal throws with the center's line). */
export async function kurocoAgentCreate(name: string, agentName: string, modelKey: string | null): Promise<KurocoSavedAgent> {
  return (await graphql.request<{ createKurocoAgent: KurocoSavedAgent }>(CREATE_KUROCO_AGENT_MUTATION, { name, agentName, modelKey })).createKurocoAgent;
}

export async function kurocoAgentRemove(id: string): Promise<boolean> {
  return (await graphql.request<{ removeKurocoAgent: boolean }>(REMOVE_KUROCO_AGENT_MUTATION, { id })).removeKurocoAgent;
}

/** The registered Kuroco agents to offer. Empty on a center that cannot tell them (older, or the read failed): the screen stays as it was. */
export async function fetchKurocoCandidates(): Promise<KurocoCandidate[]> {
  try { return kurocoCandidates(await agentPluginApi.listRegisteredAgents?.()); } catch { return []; }
}

/**
 * Add a registered Kuroco agent: the auth gate, then the save. `showAuthApp` is the Host's "show Kuroco's auth App";
 * without one, an agent that needs auth is refused (`host-unavailable`) and no row is made.
 */
export function kurocoAgentAdd(input: { name: string; agentName: string; modelKey: string | null }, showAuthApp?: (view: KurocoAuthView) => Promise<KurocoAuthAppOutcome>): Promise<KurocoAddResult> {
  return addKurocoAgent({ readAuth: fetchKurocoAgentAuth, create: kurocoAgentCreate, ...(showAuthApp ? { showAuthApp } : {}) }, input);
}
