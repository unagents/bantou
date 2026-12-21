// The agent and model a session runs on a remote Server (protocol 2.5.0; Center side of #43). Types and GraphQL documents only:
// the screens (packages/ui, web, desktop) own how they are shown. The state / refusal wording is the Center's (`message`).

/**
 * The state of a saved selection, checked against the Server's capabilities now. Only `usable` is sent.
 * `out-of-scope` = the Server is outside the session's `settings.servers` (not asked, cannot be sent) / `checking` = the Server has not answered yet
 * (returned early so that one silent Server does not hold the others): `sessionsChanged` (reason `changed`) tells when it is settled, then read again.
 * `unreadable` = the saved record cannot be read (or there are two for one Server), so launches are refused: `pluginId` / `modelId` may be empty; save that Server again or remove it.
 * A row whose `server` is an empty string = a record whose Server cannot be read: every row of the session is `unreadable` until it is removed (removeRemoteAgent with an empty `server`).
 */
export type RemoteAgentState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model" | "out-of-scope" | "checking" | "unreadable";

/**
 * `known` = capabilities listed / `unsupported` = a selection cannot be sent (answered without them, or with ones this Center cannot read; do not judge by `version`) /
 * `checking` = no answer yet: ask again (the same question goes on; settled in about 5 seconds at most, no event) / `unknown` = not known now (disconnected, no answer).
 */
export type RemoteAgentServerState = "known" | "unsupported" | "checking" | "unknown";

export interface RemoteAgentModel {
  modelId: string;
  label: string;
}
export interface RemoteAgentPlugin {
  pluginId: string;
  models: RemoteAgentModel[];
  defaultModelId: string | null;
}
export interface RemoteAgentServer {
  name: string;
  connected: boolean;
  state: RemoteAgentServerState;
  version: string | null;
  /** Supports the new launch (selection version 2). null: capabilities not known. */
  launchV2?: boolean | null;
  /** Only when state = known. */
  agents: RemoteAgentPlugin[] | null;
  /** A sentence for the user when state is not `known` (tells "does not support a selection" from "this Center cannot read it", both `unsupported`). */
  message: string | null;
}
export interface RemoteAgentServerList {
  brokerError: string | null;
  servers: RemoteAgentServer[];
}
/** A saved selection of a session (one per server at most) with its state now. */
export interface RemoteAgentSelection {
  server: string;
  pluginId: string;
  modelId: string;
  state: RemoteAgentState;
  /** A sentence for the user when state is not `usable`. */
  message: string | null;
}

const SELECTION_FIELDS = "server pluginId modelId state message";

export const REMOTE_AGENT_SERVERS_QUERY = `query RemoteAgentServers { remoteAgentServers { brokerError servers { name connected state version launchV2 message agents { pluginId defaultModelId models { modelId label } } } } }`;
/** One session only: the Center asks the Servers of its selections, not those of every session. */
export const SESSION_REMOTE_AGENTS_QUERY = `query SessionRemoteAgents($name: String!) { session(name: $name) { name remoteAgents { ${SELECTION_FIELDS} } } }`;
export const SET_REMOTE_AGENT_MUTATION = `mutation SetRemoteAgent($session: String!, $server: String!, $pluginId: String!, $modelId: String!) { setRemoteAgent(session: $session, server: $server, pluginId: $pluginId, modelId: $modelId) { ${SELECTION_FIELDS} } }`;
export const REMOVE_REMOTE_AGENT_MUTATION = `mutation RemoveRemoteAgent($session: String!, $server: String!) { removeRemoteAgent(session: $session, server: $server) { ${SELECTION_FIELDS} } }`;
