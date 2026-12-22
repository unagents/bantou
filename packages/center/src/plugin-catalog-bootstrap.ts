// カタログの初回登録と、起動後の取得・配置の配線（external-plugin-catalog §3）。
// - file が無い時だけ、公式の宣言を 1 回の書き込みで登録する（revision 1）。在れば足し直さない・上書きしない。
// - 宣言が空なら file を作らない（後で宣言が入った時に初回登録が働くように）。
// - 取得・配置は注入された prepare に非同期で渡す。起動は待たない。失敗は「未導入」とバックオフの再試行。
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { validateCatalogV1, type CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { atomicWriteSync } from "./atomic-file.ts";
import { openPluginCatalogStore, type CatalogChange, type CatalogEntryShell, type PluginCatalogStore } from "./plugin-catalog-store.ts";

/** プラグインの取得・配置（#82 の別の作業）。成功で解決、失敗・オフラインで reject。 */
export type PluginPreparer = (plugin: CatalogPlugin) => Promise<void>;
export const noPreparer: PluginPreparer = async () => { throw new Error("準備の仕組みが無い"); };

export interface PluginInstallStatus {
  pluginId: string;
  state: "not-installed" | "preparing" | "ready";
  attempts: number;
  lastError: string | null;
  /** 次の再試行の時刻（ms）。再試行待ちでなければ null。 */
  nextRetryAt: number | null;
}

export interface PluginCatalogHandle {
  /** 宣言が空で file も無い間は null。 */
  store: PluginCatalogStore | null;
  statuses(): PluginInstallStatus[];
  close(): void;
}

export interface BootstrapOptions {
  file: string;
  declarations: readonly CatalogPlugin[];
  prepare?: PluginPreparer;
  log?: (m: string) => void;
  newCatalogId?: () => string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export function bootstrapPluginCatalog(o: BootstrapOptions): PluginCatalogHandle {
  const log = o.log ?? (() => {});
  const prepare = o.prepare ?? noPreparer;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  const base = o.backoffBaseMs ?? 5_000;
  const max = o.backoffMaxMs ?? 10 * 60_000;

  // file が在っても revision 0（空）なら、まだ何も採用していないので初回登録の対象（catalogId は引き継ぐ）。
  let emptyId: string | null = null;
  if (existsSync(o.file)) {
    try {
      const c = JSON.parse(readFileSync(o.file, "utf8"))?.catalog;
      if (c?.revision === 0 && typeof c.catalogId === "string" && Array.isArray(c.plugins) && c.plugins.length === 0) emptyId = c.catalogId;
    } catch { /* 壊れた file は open が断る */ }
  }
  if (!existsSync(o.file) || emptyId !== null) {
    if (o.declarations.length === 0 && emptyId === null) return { store: null, statuses: () => [], close() {} };
    if (o.declarations.length === 0) { /* 空の file のまま開く */ } else {
    // 初回登録: 検証済みの revision 1 を 1 回の書き込みで置く（途中状態を作らない）。
    const catalogId = emptyId ?? (o.newCatalogId ?? (() => `c-${randomBytes(12).toString("hex")}`))();
    const v = validateCatalogV1({ schemaVersion: 1, catalogId, revision: 1, plugins: [...o.declarations] });
    if (!v.ok) throw new Error(`公式の宣言が契約に合わない: ${v.problems.join("; ")}`);
    const changes: CatalogChange[] = v.value.plugins.map((p) => ({ op: "upsert", pluginId: p.pluginId, entry: p as unknown as CatalogEntryShell }));
    atomicWriteSync(o.file, JSON.stringify({ version: 1, catalog: v.value, history: [{ revision: 1, changes }] }, null, 2) + "\n");
    log(`公式のプラグインを初回登録した（${v.value.plugins.map((p) => p.pluginId).join(", ")}）`);
    }
  }
  const store = openPluginCatalogStore({ file: o.file, newCatalogId: o.newCatalogId });

  const officialIds = new Set(o.declarations.map((d) => d.pluginId));
  const st = new Map<string, PluginInstallStatus>();
  const timers = new Set<unknown>();
  let closed = false;

  const attempt = async (p: CatalogPlugin): Promise<void> => {
    const s = st.get(p.pluginId)!;
    if (closed) return;
    s.state = "preparing"; s.nextRetryAt = null;
    try {
      await prepare(p);
      s.state = "ready"; s.lastError = null;
    } catch (e) {
      s.attempts += 1;
      s.state = "not-installed";
      s.lastError = e instanceof Error ? e.message : String(e);
      if (closed) return;
      const delay = Math.min(max, base * 2 ** (s.attempts - 1));
      s.nextRetryAt = now() + delay;
      log(`${p.pluginId} を準備できない（未導入。${Math.round(delay / 1000)} 秒後に再試行）: ${s.lastError}`);
      const t = setTimer(() => { timers.delete(t); void attempt(p); }, delay);
      timers.add(t);
    }
  };

  for (const p of store.snapshot().plugins) {
    if (!officialIds.has(p.pluginId) || !p.enabled) continue;
    st.set(p.pluginId, { pluginId: p.pluginId, state: "not-installed", attempts: 0, lastError: null, nextRetryAt: null });
    // 起動を待たせない: 最初の取得は次の tick 以降に始める。
    const t0 = setTimer(() => { timers.delete(t0); void attempt(p); }, 0);
    timers.add(t0);
  }

  return {
    store,
    statuses: () => [...st.values()].map((s) => ({ ...s })),
    close() { closed = true; for (const t of timers) clearTimer(t); timers.clear(); },
  };
}
