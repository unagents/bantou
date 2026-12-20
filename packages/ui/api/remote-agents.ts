// The agent and model a session runs on a remote Server (#43). The documents are the same as center-client's remote-agents.ts
// (the ui package does not import center-client). An older center without them: `null` (the section is not shown, no error).
import { graphql } from "./graphql";
import { isSchemaRejection } from "./session-changes-util";

export type RemoteAgentState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model" | "out-of-scope" | "checking" | "unreadable";
export interface RemoteAgentModel { modelId: string; label: string }
export interface RemoteAgentPlugin { pluginId: string; models: RemoteAgentModel[]; defaultModelId: string | null }
export interface RemoteAgentServer { name: string; connected: boolean; state: "known" | "unsupported" | "checking" | "unknown"; version: string | null; agents: RemoteAgentPlugin[] | null; message?: string | null }
export interface RemoteAgentSelection { server: string; pluginId: string; modelId: string; state: RemoteAgentState; message: string | null }

const FIELDS = "server pluginId modelId state message";
const Q_SERVERS = `query RemoteAgentServers { remoteAgentServers { brokerError servers { name connected state version message agents { pluginId defaultModelId models { modelId label } } } } }`;
const Q_SESSION = `query SessionRemoteAgents($name: String!) { session(name: $name) { name remoteAgents { ${FIELDS} } } }`;
const M_SET = `mutation SetRemoteAgent($session: String!, $server: String!, $pluginId: String!, $modelId: String!) { setRemoteAgent(session: $session, server: $server, pluginId: $pluginId, modelId: $modelId) { ${FIELDS} } }`;
const M_REMOVE = `mutation RemoveRemoteAgent($session: String!, $server: String!) { removeRemoteAgent(session: $session, server: $server) { ${FIELDS} } }`;

/** The Servers' capabilities. null = this center does not have the remote agents (older). */
export async function fetchRemoteAgentServers(): Promise<{ brokerError: string | null; servers: RemoteAgentServer[] } | null> {
  try {
    return (await graphql.request<{ remoteAgentServers: { brokerError: string | null; servers: RemoteAgentServer[] } }>(Q_SERVERS)).remoteAgentServers;
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}
/** The saved selections of a session. null = older center. */
export async function fetchSessionRemoteAgents(name: string): Promise<RemoteAgentSelection[] | null> {
  try {
    const r = await graphql.request<{ session: { name: string; remoteAgents: RemoteAgentSelection[] } | null }>(Q_SESSION, { name });
    return r.session?.remoteAgents ?? [];
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}
export const setRemoteAgent = async (session: string, server: string, pluginId: string, modelId: string) =>
  (await graphql.request<{ setRemoteAgent: RemoteAgentSelection[] }>(M_SET, { session, server, pluginId, modelId })).setRemoteAgent;
export const removeRemoteAgent = async (session: string, server: string) =>
  (await graphql.request<{ removeRemoteAgent: RemoteAgentSelection[] }>(M_REMOVE, { session, server })).removeRemoteAgent;

/** What the screen says per state (the Center's own `message` is added when it has one). */
export const REMOTE_STATE_TEXT: Record<RemoteAgentState, string> = {
  usable: "使える",
  unreachable: "応答なし",
  "unsupported-server": "非対応",
  "unknown-plugin": "エージェントが無い",
  "unknown-model": "モデルが無い",
  "out-of-scope": "この session の範囲の外",
  checking: "確かめています",
  unreadable: "保存した設定を読めません。選び直すか、消してください",
};
/** The label of a state; a state this screen does not know (a newer Center) shows as it is, the Center's `message` follows. */
export const remoteStateText = (state: string): string => (REMOTE_STATE_TEXT as Record<string, string>)[state] ?? state;
export const REMOTE_BLOCKED_NOTE = "この server への起動は止まります";
