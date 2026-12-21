// エージェントプラグイン管理（external-plugin-catalog §2.2・§3）。カタログの store の前に立ち、入力を共通契約で検証する。
// 追加は「準備中」として受け、版を決めて採用する関数（別の作業）を注入できる。採用できるまでカタログ（revision）には入れない。
import { canonicalJson, normalizeSource, pluginId as checkPluginId, validateExecution, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { PluginCatalogError, type PluginCatalogStore } from "./plugin-catalog-store.ts";
import type { PluginInstallStatus } from "./plugin-catalog-bootstrap.ts";

/** 採用の関数（版・成果物・execution を決めて 1 項目を返す）。 */
export type PluginAdopter = (req: { pluginId: string; source: PluginSource }) => Promise<CatalogPlugin>;

export interface PluginEntryView {
  pluginId: string;
  enabled: boolean;
  source: PluginSource;
  pluginVersion: string | null;
  contractVersion: string | null;
  execution: CatalogPlugin["execution"] | null;
  state: "ready" | "preparing" | "not-installed" | "failed";
  lastError: string | null;
}
export interface PluginCatalogView { catalogId: string; revision: number; plugins: PluginEntryView[] }

export interface PluginCatalogAdmin {
  list(): PluginCatalogView;
  add(input: { pluginId: unknown; source: unknown }): Promise<PluginCatalogView>;
  setEnabled(pluginId: unknown, enabled: boolean): Promise<PluginCatalogView>;
  remove(pluginId: unknown): Promise<PluginCatalogView>;
  setExecution(pluginId: unknown, execution: unknown): Promise<PluginCatalogView>;
  /** 進行中の採用が済むまで待つ（test 用）。 */
  idle(): Promise<void>;
}

export function createPluginCatalogAdmin(o: { store: PluginCatalogStore; statuses?: () => PluginInstallStatus[]; adopt?: PluginAdopter }): PluginCatalogAdmin {
  const { store } = o;
  const pending = new Map<string, { source: PluginSource; error: string | null }>();
  const running = new Set<Promise<void>>();
  const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

  const id = (v: unknown): string => {
    const p: string[] = [];
    const r = checkPluginId(v, "pluginId", p);
    if (r === null || p.length) throw new PluginCatalogError(`pluginId が不正: ${p.join("; ")}`);
    return r;
  };
  const find = (pid: string): CatalogPlugin | undefined => store.snapshot().plugins.find((p) => p.pluginId === pid);
  const need = (pid: string): CatalogPlugin => {
    const p = find(pid);
    if (!p) throw new PluginCatalogError(pending.has(pid) ? `準備中の pluginId は変えられない: ${pid}` : `未登録の pluginId: ${pid}`);
    return p;
  };

  function view(): PluginCatalogView {
    const c = store.snapshot();
    const st = new Map((o.statuses?.() ?? []).map((s) => [s.pluginId, s]));
    const plugins: PluginEntryView[] = c.plugins.map((p) => {
      const s = st.get(p.pluginId);
      return { pluginId: p.pluginId, enabled: p.enabled, source: p.source, pluginVersion: p.pluginVersion, contractVersion: p.contractVersion, execution: p.execution, state: s ? s.state : "ready", lastError: s?.lastError ?? null };
    });
    for (const [pid, q] of pending) plugins.push({ pluginId: pid, enabled: false, source: q.source, pluginVersion: null, contractVersion: null, execution: null, state: q.error ? "failed" : "preparing", lastError: q.error });
    plugins.sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0));
    return { catalogId: c.catalogId, revision: c.revision, plugins };
  }

  function startAdopt(pid: string, source: PluginSource): void {
    if (!o.adopt) return;
    const q = pending.get(pid)!;
    q.error = null;
    const job = (async () => {
      try {
        const plugin = await o.adopt!({ pluginId: pid, source });
        if (plugin.pluginId !== pid || !same(plugin.source, source)) throw new Error("採用の結果が要求（pluginId・配布元）と違う");
        if (pending.get(pid) !== q) return; // 取り消された
        await store.mutate([{ op: "upsert", plugin }]);
        pending.delete(pid);
      } catch (e) {
        if (pending.get(pid) === q) q.error = e instanceof Error ? e.message : String(e);
      }
    })();
    running.add(job);
    void job.finally(() => running.delete(job));
  }

  return {
    list: view,
    async add(input) {
      const pid = id(input.pluginId);
      const src = normalizeSource(input.source);
      if (!src.ok) throw new PluginCatalogError(`配布元が不正: ${src.problems.join("; ")}`);
      const cur = find(pid);
      const q = pending.get(pid);
      const existing = cur?.source ?? q?.source;
      if (existing && !same(existing, src.value)) throw new PluginCatalogError(`pluginId ${pid} は別の配布元で登録済み（暗黙に上書きしない。先に削除する）`);
      if (cur) return view();
      if (q) { if (q.error) startAdopt(pid, src.value); return view(); }
      pending.set(pid, { source: src.value, error: null });
      startAdopt(pid, src.value);
      return view();
    },
    async setEnabled(pluginId, enabled) {
      if (typeof enabled !== "boolean") throw new PluginCatalogError("enabled は真偽値");
      const p = need(id(pluginId));
      await store.mutate([enabled ? { op: "upsert", plugin: { ...p, enabled: true } } : { op: "disable", pluginId: p.pluginId }]);
      return view();
    },
    async remove(pluginId) {
      const pid = id(pluginId);
      if (pending.has(pid) && !find(pid)) { pending.delete(pid); return view(); }
      need(pid);
      await store.mutate([{ op: "remove", pluginId: pid }]);
      pending.delete(pid);
      return view();
    },
    async setExecution(pluginId, execution) {
      const p = need(id(pluginId));
      const v = validateExecution(execution);
      if (!v.ok) throw new PluginCatalogError(`execution が不正: ${v.problems.join("; ")}`);
      await store.mutate([{ op: "upsert", plugin: { ...p, execution: v.value } }]);
      return view();
    },
    async idle() { while (running.size) await Promise.all([...running]); },
  };
}
