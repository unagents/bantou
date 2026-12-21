// Agent plugin management (external-plugin-catalog §3): the calls of the screen. Writes need a desktop-kind key (else FORBIDDEN).
import { clientKind } from "./approvals";
import { graphql } from "./graphql";
import {
  ADD_AGENT_PLUGIN_MUTATION,
  AGENT_PLUGIN_CATALOG_QUERY,
  REMOVE_AGENT_PLUGIN_MUTATION,
  SET_AGENT_PLUGIN_ENABLED_MUTATION,
  SET_AGENT_PLUGIN_EXECUTION_MUTATION,
} from "./agent-plugin-docs";
import type { AgentPluginCatalog, AgentPluginExecution, AgentPluginSource } from "./agent-plugin-util";

export interface AgentPluginApi {
  list(): Promise<AgentPluginCatalog>;
  /** The kind of this connection's key (`centerInfo.clientKind`); null: not told. Writes need "desktop". */
  clientKind?(): Promise<string | null>;
  add(pluginId: string, source: AgentPluginSource): Promise<AgentPluginCatalog>;
  setEnabled(pluginId: string, enabled: boolean): Promise<AgentPluginCatalog>;
  remove(pluginId: string): Promise<AgentPluginCatalog>;
  setExecution(pluginId: string, execution: AgentPluginExecution): Promise<AgentPluginCatalog>;
}

export const agentPluginApi: AgentPluginApi = {
  clientKind,
  list: async () => (await graphql.request<{ agentPluginCatalog: AgentPluginCatalog }>(AGENT_PLUGIN_CATALOG_QUERY)).agentPluginCatalog,
  add: async (pluginId, source) => (await graphql.request<{ addAgentPlugin: AgentPluginCatalog }>(ADD_AGENT_PLUGIN_MUTATION, { pluginId, source })).addAgentPlugin,
  setEnabled: async (pluginId, enabled) => (await graphql.request<{ setAgentPluginEnabled: AgentPluginCatalog }>(SET_AGENT_PLUGIN_ENABLED_MUTATION, { pluginId, enabled })).setAgentPluginEnabled,
  remove: async (pluginId) => (await graphql.request<{ removeAgentPlugin: AgentPluginCatalog }>(REMOVE_AGENT_PLUGIN_MUTATION, { pluginId })).removeAgentPlugin,
  setExecution: async (pluginId, execution) => (await graphql.request<{ setAgentPluginExecution: AgentPluginCatalog }>(SET_AGENT_PLUGIN_EXECUTION_MUTATION, { pluginId, execution })).setAgentPluginExecution,
};
