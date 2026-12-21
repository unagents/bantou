// The GraphQL documents of the remote agents. Pure strings: no import, so a test can load them without the `~` alias (Nuxt / Tauri).
const FIELDS = "server pluginId modelId state message";
export const Q_SERVERS = `query RemoteAgentServers { remoteAgentServers { brokerError servers { name connected state version launchV2 message agents { pluginId defaultModelId models { modelId label } } } } }`;
export const Q_SESSION = `query SessionRemoteAgents($name: String!) { session(name: $name) { name remoteAgents { ${FIELDS} } } }`;
export const M_SET = `mutation SetRemoteAgent($session: String!, $server: String!, $pluginId: String!, $modelId: String!) { setRemoteAgent(session: $session, server: $server, pluginId: $pluginId, modelId: $modelId) { ${FIELDS} } }`;
export const M_REMOVE = `mutation RemoveRemoteAgent($session: String!, $server: String!) { removeRemoteAgent(session: $session, server: $server) { ${FIELDS} } }`;
