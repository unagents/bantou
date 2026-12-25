// エージェントプラグイン管理（external-plugin-catalog §2.2・§3）。カタログの store の前に立ち、入力を共通契約で検証する。
// 追加は「準備中」として受け、版を決めて採用する関数（別の作業）を注入できる。採用できるまでカタログ（revision）には入れない。
import { canonicalJson, normalizeSource, pluginId as checkPluginId, validateExecution, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { executionProblems, missingRequired, type PluginInfo } from "./kuroco-port.ts";
import { PluginCatalogError, type PluginCatalogStore } from "./plugin-catalog-store.ts";
import { readFileSync } from "node:fs";
import { atomicWriteSync } from "./atomic-file.ts";
import type { CenterPluginDistribution } from "./plugin-catalog-distribution.ts";
import type { PluginUpdateStatus } from "./plugin-catalog-update.ts";
import type { PluginInstallStatus } from "./plugin-catalog-bootstrap.ts";
import type { AgentInfo } from "./kuroco-port.ts";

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
  /** 採用した版のモデル（Kuroco の PluginInfo.models: id・displayName・default?）。採用前・info が無い間は null。 */
  models: PluginInfo["models"] | null;
  /** 利用側（Kuroco SDK）の台帳の照会結果（AgentInfo: models の key・value と defaultModel）。SDK が返した形のまま。台帳に無い・照会の口が無い・照会に失敗した間は null。 */
  agentModels: AgentInfo | null;
  /** 採用した版の設定（Kuroco の PluginInfo.settings: key → { type, default?, required? }）。 */
  settingsSchema: PluginInfo["settings"] | null;
  /** 新しい版の検知の最後の時刻（epoch ms）。検知していない・採用前は null。 */
  lastCheckAt: number | null;
  /** 新しい版を採用できず現行を維持している理由（検知の失敗）。成功・未検知は null。 */
  updateError: string | null;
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

export function createPluginCatalogAdmin(o: {
  store: PluginCatalogStore; statuses?: () => PluginInstallStatus[]; adopt?: PluginAdopter;
  /** Center 自身の版別キャッシュの準備（採用後に非同期で始める）と、manifest の読み出し。 */
  distribution?: Pick<CenterPluginDistribution, "ensure" | "status" | "infoOf">;
  /** 採用待ちを保存する file（カタログとは別。revision に入れず、Server へ送らない）。無ければメモリだけ。 */
  pendingFile?: string;
  /** 失敗した採用の再試行の最初の待ち（ms。倍々で retryMaxMs まで）。pendingFile がある時だけ再試行する。 */
  retryBaseMs?: number; retryMaxMs?: number;
  /** 新しい版の検知の状態（一覧に最後の時刻と現行維持の理由を出す）。 */
  updater?: { statuses(): PluginUpdateStatus[] };
  /**
   * 利用側（Kuroco SDK）の台帳照会（#83）。pluginId から SDK のエージェント名への対応は渡す側が決める（ここでは決めない）。
   * 読むだけの照会で、loadAgent（登録）・createAgent（起動）を呼ばない物を渡す。無ければ一覧の agentModels は null。
   */
  agentModels?: (pluginId: string) => AgentInfo | null;
  log?: (m: string) => void;
}): PluginCatalogAdmin {
  const { store } = o;
  const pending = new Map<string, { source: PluginSource; error: string | null; fails?: number; timer?: ReturnType<typeof setTimeout> }>();
  let persist = true; // 待ちの file が壊れていたら、上書きしない
  const save = (): void => {
    if (!o.pendingFile || !persist) return;
    const items = [...pending].map(([pluginId, q]) => ({ pluginId, source: q.source, state: q.error ? "failed" : "preparing", error: q.error }));
    try { atomicWriteSync(o.pendingFile, JSON.stringify({ version: 1, pending: items }, null, 2) + "\n"); } catch (e) { o.log?.(`採用待ちを保存できない: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const loaded: Array<[string, PluginSource]> = [];
  if (o.pendingFile) {
    let raw: string | null = null;
    try { raw = readFileSync(o.pendingFile, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") { persist = false; o.log?.(`採用待ちの file を読めない（上書きしない）: ${String(e)}`); } }
    if (raw !== null) {
      try {
        const j = JSON.parse(raw) as { version?: unknown; pending?: unknown };
        if (j.version !== 1 || !Array.isArray(j.pending)) throw new Error("形式が違う");
        const items: Array<[string, PluginSource, string | null]> = [];
        for (const it of j.pending as Array<Record<string, unknown>>) {
          const p: string[] = [];
          const pid = checkPluginId(it?.pluginId, "pluginId", p);
          const ns = normalizeSource(it?.source);
          if (pid === null || p.length || !ns.ok) throw new Error("項目が不正");
          items.push([pid, ns.value, typeof it.error === "string" ? it.error : null]);
        }
        for (const [pid, source, error] of items) {
          if (store.snapshot().plugins.some((x) => x.pluginId === pid)) continue; // 採用済み
          pending.set(pid, { source, error });
          loaded.push([pid, source]);
        }
      } catch (e) { persist = false; o.log?.(`採用待ちの file が壊れている（上書きしない）: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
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
    const us = new Map((o.updater?.statuses() ?? []).map((u) => [u.pluginId, u]));
    const plugins: PluginEntryView[] = c.plugins.map((p) => {
      const u = us.get(p.pluginId);
      const s = st.get(p.pluginId);
      const d = o.distribution?.status(p);
      const m = o.distribution?.infoOf(p) ?? null;
      // 台帳照会の失敗で一覧を止めない（その行だけ null にして log に出す）
      let am: AgentInfo | null = null;
      try { am = o.agentModels?.(p.pluginId) ?? null; } catch (e) { o.log?.(`台帳照会に失敗（${p.pluginId}）: ${e instanceof Error ? e.message : String(e)}`); }
      const base = { pluginId: p.pluginId, enabled: p.enabled, source: p.source, pluginVersion: p.pluginVersion, contractVersion: p.contractVersion, execution: p.execution, models: m?.models ?? null, agentModels: am, settingsSchema: m?.settings ?? null, lastCheckAt: u?.lastCheckAt ?? null, updateError: u?.lastError ?? null };
      if (s) return { ...base, state: s.state, lastError: s.lastError };
      if (d) {
        const need = d.state === "ready" && m ? missingRequired(m.settings, p.execution.settings) : [];
        return { ...base, state: d.state, lastError: need.length ? `設定が要る: ${need.join(", ")}` : d.error };
      }
      return { ...base, state: o.distribution ? (p.enabled ? "preparing" : "not-installed") : "ready", lastError: null };
    });
    for (const [pid, q] of pending) plugins.push({ pluginId: pid, enabled: false, source: q.source, pluginVersion: null, contractVersion: null, execution: null, state: q.error ? "failed" : "preparing", lastError: q.error, models: null, agentModels: null, settingsSchema: null, lastCheckAt: null, updateError: null });
    plugins.sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0));
    return { catalogId: c.catalogId, revision: c.revision, plugins };
  }

  function clearPending(pid: string): void {
    const q = pending.get(pid);
    if (q?.timer) clearTimeout(q.timer);
    pending.delete(pid);
  }

  function startAdopt(pid: string, source: PluginSource): void {
    if (!o.adopt) return;
    const q = pending.get(pid)!;
    q.error = null;
    if (q.timer) { clearTimeout(q.timer); delete q.timer; }
    const job = (async () => {
      try {
        const plugin = await o.adopt!({ pluginId: pid, source });
        if (plugin.pluginId !== pid || !same(plugin.source, source)) throw new Error("採用の結果が要求（pluginId・配布元）と違う");
        if (pending.get(pid) !== q) return; // 取り消された
        await store.mutateWith((cur) => (cur.plugins.some((x) => x.pluginId === pid) ? [] : [{ op: "upsert", plugin }])); // 既に在れば上書きしない
        pending.delete(pid);
        save();
        o.distribution?.ensure(plugin);
      } catch (e) {
        if (pending.get(pid) === q) {
          q.error = e instanceof Error ? e.message : String(e);
          save();
          if (o.pendingFile && o.retryBaseMs) {
            q.fails = (q.fails ?? 0) + 1;
            const wait = Math.min(o.retryMaxMs ?? 600_000, o.retryBaseMs * 2 ** (q.fails - 1));
            q.timer = setTimeout(() => { delete q.timer; if (pending.get(pid) === q) startAdopt(pid, source); }, wait);
            q.timer.unref?.();
          }
        }
      }
    })();
    running.add(job);
    void job.finally(() => running.delete(job));
  }

  for (const [pid, source] of loaded) startAdopt(pid, source);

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
      save();
      startAdopt(pid, src.value);
      return view();
    },
    async setEnabled(pluginId, enabled) {
      if (typeof enabled !== "boolean") throw new PluginCatalogError("enabled は真偽値");
      const pid = id(pluginId);
      need(pid);
      await store.mutateWith((cur) => {
        const c = cur.plugins.find((x) => x.pluginId === pid);
        if (!c) throw new PluginCatalogError(`未登録の pluginId: ${pid}`);
        return [enabled ? { op: "upsert", plugin: { ...c, enabled: true } } : { op: "disable", pluginId: pid }];
      });
      const now = find(pid);
      if (enabled && now) o.distribution?.ensure(now);
      return view();
    },
    async remove(pluginId) {
      const pid = id(pluginId);
      if (pending.has(pid) && !find(pid)) { clearPending(pid); save(); return view(); }
      need(pid);
      await store.mutate([{ op: "remove", pluginId: pid }]);
      clearPending(pid); save();
      return view();
    },
    async setExecution(pluginId, execution) {
      const pid = id(pluginId);
      const read = need(pid);
      const v = validateExecution(execution);
      if (!v.ok) throw new PluginCatalogError(`execution が不正: ${v.problems.join("; ")}`);
      await store.mutateWith((cur) => {
        const c = cur.plugins.find((x) => x.pluginId === pid);
        if (!c) throw new PluginCatalogError(`未登録の pluginId: ${pid}`);
        if (c.pluginVersion !== read.pluginVersion) { // 読んでいる間に新しい版が採用された: 新しい版の設定スキーマで検証し直す
          const m = o.distribution?.infoOf(c);
          if (!m) throw new PluginCatalogError(`版が ${read.pluginVersion} から ${c.pluginVersion} に変わったが、新しい版の manifest が読めず設定を検証できない`);
          const probs = executionProblems(v.value, m);
          if (probs.length) throw new PluginCatalogError(`版が ${read.pluginVersion} から ${c.pluginVersion} に変わり、新しい版の設定に合わない: ${probs.join("; ")}`);
        }
        return [{ op: "upsert", plugin: { ...c, execution: v.value } }];
      });
      return view();
    },
    async idle() { while (running.size) await Promise.all([...running]); },
  };
}
