// The GraphQL documents of the agent plugin management: the same text as center-client's agent-plugins.ts (the ui package does not
// import center-client; test/agent-plugins.test.ts compares them). Pure strings.
const FIELDS = "catalogId revision plugins { pluginId enabled source pluginVersion contractVersion execution state lastError models settingsSchema lastCheckAt updateError }";
export const AGENT_PLUGIN_CATALOG_QUERY = `query AgentPluginCatalog { agentPluginCatalog { ${FIELDS} } }`;
export const ADD_AGENT_PLUGIN_MUTATION = `mutation AddAgentPlugin($pluginId: String!, $source: JSON!) { addAgentPlugin(pluginId: $pluginId, source: $source) { ${FIELDS} } }`;
export const SET_AGENT_PLUGIN_ENABLED_MUTATION = `mutation SetAgentPluginEnabled($pluginId: String!, $enabled: Boolean!) { setAgentPluginEnabled(pluginId: $pluginId, enabled: $enabled) { ${FIELDS} } }`;
export const REMOVE_AGENT_PLUGIN_MUTATION = `mutation RemoveAgentPlugin($pluginId: String!) { removeAgentPlugin(pluginId: $pluginId) { ${FIELDS} } }`;
export const SET_AGENT_PLUGIN_EXECUTION_MUTATION = `mutation SetAgentPluginExecution($pluginId: String!, $execution: JSON!) { setAgentPluginExecution(pluginId: $pluginId, execution: $execution) { ${FIELDS} } }`;
export const AGENT_PLUGIN_REGISTERED_AGENTS_QUERY = `query AgentPluginRegisteredAgents { agentPluginCatalog { registeredAgents { agentName models { id label } defaultModelId } } }`;
export const AGENT_PLUGIN_CATALOG_SYNC_QUERY = `query AgentPluginCatalogSync { agentPluginCatalogSync { server applied { catalogId revision } matchesMaster notified { catalogId revision } plugins { pluginId pluginVersion state reason } } }`;
