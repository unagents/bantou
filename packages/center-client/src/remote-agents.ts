// The agent and model a session runs on a remote Server (protocol 2.5.0; Center side of #43). Types and GraphQL documents only:
// the screens (packages/ui, web, desktop) own how they are shown. The state / refusal wording is the Center's (`message`).

/** The state of a saved selection, checked against the Server's capabilities now. Only `usable` is sent. */
export type RemoteAgentState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model";

/** `known` = capabilities listed / `unsupported` = a selection cannot be sent (answered without them, or with ones this Center cannot read; do not judge by `version`) / `unknown` = not known now (disconnected, no answer). */
export type RemoteAgentServerState = "known" | "unsupported" | "unknown";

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
  /** Only when state = known. */
  agents: RemoteAgentPlugin[] | null;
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

export const REMOTE_AGENT_SERVERS_QUERY = `query RemoteAgentServers { remoteAgentServers { brokerError servers { name connected state version agents { pluginId defaultModelId models { modelId label } } } } }`;
export const SESSION_REMOTE_AGENTS_QUERY = `query SessionRemoteAgents { sessions { name remoteAgents { ${SELECTION_FIELDS} } } }`;
export const SET_REMOTE_AGENT_MUTATION = `mutation SetRemoteAgent($session: String!, $server: String!, $pluginId: String!, $modelId: String!) { setRemoteAgent(session: $session, server: $server, pluginId: $pluginId, modelId: $modelId) { ${SELECTION_FIELDS} } }`;
export const REMOVE_REMOTE_AGENT_MUTATION = `mutation RemoveRemoteAgent($session: String!, $server: String!) { removeRemoteAgent(session: $session, server: $server) { ${SELECTION_FIELDS} } }`;
