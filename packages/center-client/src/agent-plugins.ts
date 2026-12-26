// Agent plugin management (external-plugin-catalog §2.2 / §3): GraphQL documents and types only. Desktop and Web use the same documents;
// the screens own how they are shown. Writes need a desktop-kind key at the Center (otherwise FORBIDDEN); reads are open like the settings.

export type AgentPluginState = "ready" | "preparing" | "not-installed" | "failed";
/** The source: one HTTPS version-list URL (public and private alike; no secrets). */
export type AgentPluginSource = { type: "https"; url: string };
export interface AgentPluginExecution {
  modes: ("interactive" | "worker")[];
  startupTimeoutMs: number;
  settingsSchemaVersion: number;
  settings: Record<string, string | number | boolean>;
}
export interface AgentPluginEntry {
  pluginId: string;
  enabled: boolean;
  source: AgentPluginSource;
  /** null while the plugin is being prepared (not adopted yet). */
  pluginVersion: string | null;
  contractVersion: string | null;
  execution: AgentPluginExecution | null;
  state: AgentPluginState;
  lastError: string | null;
  /** The adopted version's manifest models (the manifest is the source of truth). null before adoption. */
  models: AgentPluginModels | null;
  /** The adopted version's manifest settings schema. null before adoption. */
  settingsSchema: AgentPluginSettingsSchema | null;
  /** Last time a newer version was looked for (epoch ms). null if never / not adopted. */
  lastCheckAt: number | null;
  /** Why a newer version was not adopted (the current one is kept). null if none. */
  updateError: string | null;
}
/** Kuroco's ModelInfo (provisional contract): `default` may be absent on every model, and the list may be empty. */
export type AgentPluginModels = { id: string; displayName: string; default?: boolean }[];
/** Kuroco's settings: key -> definition (no enum, `default` optional, `required` optional). */
export type AgentPluginSettingsSchema = Record<string, { type: "string" | "number" | "boolean"; default?: string | number | boolean; required?: boolean; values?: (string | number | boolean)[] }>;
export type AgentPluginSettingField = { key: string } & AgentPluginSettingsSchema[string];
export interface AgentPluginCatalog {
  catalogId: string;
  revision: number;
  plugins: AgentPluginEntry[];
}

const FIELDS = "catalogId revision plugins { pluginId enabled source pluginVersion contractVersion execution state lastError models settingsSchema lastCheckAt updateError }";

export const AGENT_PLUGIN_CATALOG_QUERY = `query AgentPluginCatalog { agentPluginCatalog { ${FIELDS} } }`;
export const ADD_AGENT_PLUGIN_MUTATION = `mutation AddAgentPlugin($pluginId: String!, $source: JSON!) { addAgentPlugin(pluginId: $pluginId, source: $source) { ${FIELDS} } }`;
export const SET_AGENT_PLUGIN_ENABLED_MUTATION = `mutation SetAgentPluginEnabled($pluginId: String!, $enabled: Boolean!) { setAgentPluginEnabled(pluginId: $pluginId, enabled: $enabled) { ${FIELDS} } }`;
export const REMOVE_AGENT_PLUGIN_MUTATION = `mutation RemoveAgentPlugin($pluginId: String!) { removeAgentPlugin(pluginId: $pluginId) { ${FIELDS} } }`;
export const SET_AGENT_PLUGIN_EXECUTION_MUTATION = `mutation SetAgentPluginExecution($pluginId: String!, $execution: JSON!) { setAgentPluginExecution(pluginId: $pluginId, execution: $execution) { ${FIELDS} } }`;

export interface CatalogRef { catalogId: string; revision: number }
export interface PluginPrepareStatus { pluginId: string; pluginVersion: string | null; state: "ready" | "preparing" | "failed"; reason: string | null }
/** One server: the applied master revision (applied / matchesMaster) and the per-plugin preparation (plugins) are separate. A notice sent (notified) is not applied. */
export interface AgentPluginCatalogSync {
  server: string;
  applied: CatalogRef | null;
  matchesMaster: boolean;
  notified: CatalogRef | null;
  plugins: PluginPrepareStatus[];
}
/** One agent registered at Kuroco (the real name and its models). Not tied to a catalog entry: the distribution it came from cannot be told. */
export interface RegisteredAgent { agentName: string; models: { id: string; label: string }[]; defaultModelId: string | null }
/** A separate document: an older center without the field fails only this read, not the list. null: the center cannot ask Kuroco. */
export const AGENT_PLUGIN_REGISTERED_AGENTS_QUERY = `query AgentPluginRegisteredAgents { agentPluginCatalog { registeredAgents { agentName models { id label } defaultModelId } } }`;
export const AGENT_PLUGIN_CATALOG_SYNC_QUERY = `query AgentPluginCatalogSync { agentPluginCatalogSync { server applied { catalogId revision } matchesMaster notified { catalogId revision } plugins { pluginId pluginVersion state reason } } }`;
