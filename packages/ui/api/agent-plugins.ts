// Agent plugin management (external-plugin-catalog §3): the calls of the screen. Writes need a desktop-kind key (else FORBIDDEN).
import { clientKind } from "./approvals";
import { graphql } from "./graphql";
import {
  ADD_AGENT_PLUGIN_MUTATION,
  AGENT_PLUGIN_CATALOG_QUERY,
  AGENT_PLUGIN_CATALOG_SYNC_QUERY,
  AGENT_PLUGIN_REGISTERED_AGENTS_QUERY,
  REMOVE_AGENT_PLUGIN_MUTATION,
  SET_AGENT_PLUGIN_ENABLED_MUTATION,
  SET_AGENT_PLUGIN_EXECUTION_MUTATION,
} from "./agent-plugin-docs";
import type { AgentPluginCatalog, AgentPluginCatalogSync, AgentPluginExecution, AgentPluginSource, RegisteredAgent } from "./agent-plugin-util";

export interface AgentPluginApi {
  list(): Promise<AgentPluginCatalog>;
  /** Per-server applied revision and plugin preparation (#84). Absent / failing on an older center: the section is just not shown. */
  listSync?(): Promise<AgentPluginCatalogSync[]>;
  /** All agents registered at Kuroco (real names and models). null: the center cannot ask. Absent / failing on an older center: the section is just not shown. */
  listRegisteredAgents?(): Promise<RegisteredAgent[] | null>;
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
  listSync: async () => (await graphql.request<{ agentPluginCatalogSync: AgentPluginCatalogSync[] }>(AGENT_PLUGIN_CATALOG_SYNC_QUERY)).agentPluginCatalogSync,
  listRegisteredAgents: async () => (await graphql.request<{ agentPluginCatalog: { registeredAgents?: RegisteredAgent[] | null } }>(AGENT_PLUGIN_REGISTERED_AGENTS_QUERY)).agentPluginCatalog.registeredAgents ?? null,
  add: async (pluginId, source) => (await graphql.request<{ addAgentPlugin: AgentPluginCatalog }>(ADD_AGENT_PLUGIN_MUTATION, { pluginId, source })).addAgentPlugin,
  setEnabled: async (pluginId, enabled) => (await graphql.request<{ setAgentPluginEnabled: AgentPluginCatalog }>(SET_AGENT_PLUGIN_ENABLED_MUTATION, { pluginId, enabled })).setAgentPluginEnabled,
  remove: async (pluginId) => (await graphql.request<{ removeAgentPlugin: AgentPluginCatalog }>(REMOVE_AGENT_PLUGIN_MUTATION, { pluginId })).removeAgentPlugin,
  setExecution: async (pluginId, execution) => (await graphql.request<{ setAgentPluginExecution: AgentPluginCatalog }>(SET_AGENT_PLUGIN_EXECUTION_MUTATION, { pluginId, execution })).setAgentPluginExecution,
};
