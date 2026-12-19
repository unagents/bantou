// A session's extra instructions per agent (the session settings' `agentInstructions`: agent id → text).
// Each request is its own document, so a center older than the item answers a validation error for it alone (`null` = not supported).
// The pure helpers are in `agent-instructions-util.ts`.
import { graphql } from "./graphql";
import { M_SET_SESSION_AGENT_INSTRUCTIONS, Q_SESSION_AGENT_INSTRUCTIONS } from "./graphql-docs";
import { isSchemaRejection } from "./session-changes-util";
import { agentInstructionsMap, agentInstructionsPatch } from "./agent-instructions-util";

/** The session's saved texts (agent id → text). null = the center does not have them (older center). */
export async function fetchSessionAgentInstructions(name: string): Promise<Record<string, string> | null> {
  try {
    const r = await graphql.request<{ sessionSettings: { agentInstructions?: unknown } | null }>(Q_SESSION_AGENT_INSTRUCTIONS, { name });
    return agentInstructionsMap(r.sessionSettings?.agentInstructions);
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}

/** Save one agent's text (blank = remove it). The other agents' texts stay. It takes effect at the next launch; the session is not re-launched. */
export async function sessionSetAgentInstructions(name: string, agentId: string, text: string): Promise<Record<string, string>> {
  const r = await graphql.request<{ updateSessionSettings: { agentInstructions?: unknown } | null }>(M_SET_SESSION_AGENT_INSTRUCTIONS, { name, settings: agentInstructionsPatch(agentId, text) });
  return agentInstructionsMap(r.updateSessionSettings?.agentInstructions);
}
