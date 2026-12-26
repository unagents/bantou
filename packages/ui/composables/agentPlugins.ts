// The state and operations of the agent plugin management screen. The api is injected so a test runs it without a center.
import { ref } from "vue";
import { errorText, FORBIDDEN_TEXT, isForbidden, type AgentPluginCatalog, type AgentPluginCatalogSync, type AgentPluginEntry, type AgentPluginExecution, type AgentPluginSource, type RegisteredAgent } from "../api/agent-plugin-util";
import type { AgentPluginApi } from "../api/agent-plugins";

export function createAgentPlugins(api: AgentPluginApi) {
  const plugins = ref<AgentPluginEntry[]>([]);
  const loading = ref(false);
  const loadError = ref<string | null>(null);
  /** Set by a FORBIDDEN answer to a write: the operations are not offered, with the reason. */
  const readOnly = ref(false);
  const opError = ref<string | null>(null);
  const busy = ref(false);
  /** Per-server sync status; empty when the center does not tell (older center) or the read fails (not an error of the screen). */
  const syncs = ref<AgentPluginCatalogSync[]>([]);
  /** All agents registered at Kuroco; null when the center does not tell (older center / no Kuroco) or the read fails (not an error of the screen). */
  const registeredAgents = ref<RegisteredAgent[] | null>(null);

  const take = (c: AgentPluginCatalog) => void (plugins.value = c.plugins);
  async function load() {
    loading.value = true;
    try {
      take(await api.list());
      loadError.value = null;
      syncs.value = (await api.listSync?.().catch(() => null)) ?? [];
      registeredAgents.value = (await api.listRegisteredAgents?.().catch(() => null)) ?? null;
      // Judge the permission before offering writes: a key that is not the desktop kind cannot write. Unknown (older center) is left to FORBIDDEN.
      const kind = await api.clientKind?.().catch(() => null);
      if (kind && kind !== "desktop") {
        readOnly.value = true;
        opError.value = null;
      }
    } catch (e) {
      loadError.value = errorText(e);
    } finally {
      loading.value = false;
    }
  }
  /** Run a write; returns true when it was accepted. A refusal is kept as `opError` (FORBIDDEN also makes the screen read-only). */
  async function write(f: () => Promise<AgentPluginCatalog>): Promise<boolean> {
    busy.value = true;
    opError.value = null;
    try {
      take(await f());
      return true;
    } catch (e) {
      if (isForbidden(e)) {
        readOnly.value = true;
        opError.value = FORBIDDEN_TEXT;
      } else opError.value = errorText(e);
      return false;
    } finally {
      busy.value = false;
    }
  }
  return {
    plugins, syncs, registeredAgents, loading, loadError, readOnly, opError, busy, load,
    add: (id: string, s: AgentPluginSource) => write(() => api.add(id, s)),
    setEnabled: (id: string, on: boolean) => write(() => api.setEnabled(id, on)),
    remove: (id: string) => write(() => api.remove(id)),
    setExecution: (id: string, x: AgentPluginExecution) => write(() => api.setExecution(id, x)),
  };
}
