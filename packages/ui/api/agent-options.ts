// The per-agent setting items of a session (the center's `agents.options`, `Session.agentOptions`, `setSessionAgentOption`).
// The model is not among them here: it keeps its own field and mutation (`sessionSetModel`).
// Each request is its own document, so a center older than these answers a validation error for it alone (`null` = not supported).
// The types and the pure helpers are in `agent-options-util.ts`.
import { graphql } from "./graphql";
import { M_SET_SESSION_AGENT_OPTION, Q_AGENT_LOGIN_KINDS, Q_AGENT_OPTIONS, Q_SESSION_AGENT_OPTIONS } from "./graphql-docs";
import { isSchemaRejection } from "./session-changes-util";
import type { AgentOptionSpec, AgentOptionValue } from "./agent-options-util";

export { extraOptionsOf, optionValueMap, type AgentOptionSpec, type AgentOptionValue } from "./agent-options-util";

/** The setting items of every agent kind. null = the center does not have them (older center). */
export async function fetchAgentOptions(): Promise<{ id: string; options: AgentOptionSpec[] }[] | null> {
  try {
    return (await graphql.request<{ agents: { id: string; options: AgentOptionSpec[] }[] }>(Q_AGENT_OPTIONS)).agents;
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}

/**
 * The kinds whose login bantou does not handle (`agents.login` is false): the screen shows no login step or button for them.
 * An older center (it rejects the field) or a row without the field: none, so every kind keeps its login as before.
 */
export async function fetchNoLoginKinds(): Promise<string[]> {
  try {
    const rows = (await graphql.request<{ agents: { id: string; login?: boolean | null }[] }>(Q_AGENT_LOGIN_KINDS)).agents;
    return rows.filter((a) => a.login === false).map((a) => a.id);
  } catch (e) {
    if (isSchemaRejection(e)) return [];
    throw e;
  }
}

/** The session's saved values. null = the center does not have them (older center). An unknown session has none. */
export async function fetchSessionAgentOptions(name: string): Promise<AgentOptionValue[] | null> {
  try {
    const r = await graphql.request<{ session: { agentOptions: AgentOptionValue[] | null } | null }>(Q_SESSION_AGENT_OPTIONS, { name });
    return r.session?.agentOptions ?? [];
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}

/** Save one item (`value` null / empty = back to the default). It takes effect at the next launch; the session is not re-launched. */
export async function sessionSetAgentOption(name: string, key: string, value: string | null): Promise<AgentOptionValue[]> {
  const r = await graphql.request<{ setSessionAgentOption: { agentOptions: AgentOptionValue[] | null } }>(M_SET_SESSION_AGENT_OPTION, { name, key, value });
  return r.setSessionAgentOption.agentOptions ?? [];
}
