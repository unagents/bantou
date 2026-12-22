// 採用済みの項目の新しい安定版の定期の検知と採用（external-plugin-catalog §3）。
// - 起動を待たせない（最初の検知は次の tick）。以後おおむね 24 時間ごと。公式も追加も enabled の全項目が対象。
// - 検証を通った版だけを store.mutate で採用する（revision +1。Server への通知は store の onChange）。
// - 落ちたら現行を維持し、理由を状態に残して項目ごとにバックオフ。古い版の置き場は消さない。
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import type { CenterPluginDistribution } from "./plugin-catalog-distribution.ts";
import type { PluginCatalogStore } from "./plugin-catalog-store.ts";

export interface PluginUpdateStatus {
  pluginId: string;
  lastCheckAt: number | null;
  /** 直近の検知の失敗の理由。成功で null。 */
  lastError: string | null;
  attempts: number;
  nextCheckAt: number | null;
}

export interface PluginUpdater { statuses(): PluginUpdateStatus[]; checkNow(pluginId: string): Promise<void>; idle(): Promise<void>; close(): void }

export function startPluginUpdater(o: {
  store: PluginCatalogStore;
  distribution: Pick<CenterPluginDistribution, "discover" | "ensure">;
  intervalMs?: number; backoffBaseMs?: number; backoffMaxMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  log?: (m: string) => void;
}): PluginUpdater {
  const interval = o.intervalMs ?? 24 * 3600_000;
  const base = o.backoffBaseMs ?? 5 * 60_000;
  const max = o.backoffMaxMs ?? interval;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  const log = o.log ?? (() => {});
  const st = new Map<string, PluginUpdateStatus>();
  const timers = new Map<string, unknown>();
  const running = new Set<Promise<void>>();
  let closed = false;

  const schedule = (pid: string, ms: number): void => {
    if (closed) return;
    const s = st.get(pid)!;
    s.nextCheckAt = now() + ms;
    const t = setTimer(() => { timers.delete(pid); track(check(pid)); }, ms);
    timers.set(pid, t);
  };
  const track = (p: Promise<void>): Promise<void> => { running.add(p); void p.finally(() => running.delete(p)); return p; };

  const inflight = new Map<string, Promise<void>>();
  /** 同じ項目の check は 1 つだけ（重なれば走行中のものを待つ）。 */
  function check(pid: string): Promise<void> {
    const p0 = inflight.get(pid);
    if (p0) return p0;
    const p = doCheck(pid).finally(() => inflight.delete(pid));
    inflight.set(pid, p);
    return p;
  }
  async function doCheck(pid: string): Promise<void> {
    if (closed) return;
    const cur: CatalogPlugin | undefined = o.store.snapshot().plugins.find((p) => p.pluginId === pid);
    const s = st.get(pid);
    if (!cur || !cur.enabled || !s) { st.delete(pid); return; } // 外された・無効。onChange が戻ったら再開する
    s.lastCheckAt = now();
    let fail: string | null = null;
    try {
      const r = await o.distribution.discover(cur);
      if (r.status === "keep-current") fail = r.reason;
      else if (r.status === "found") {
        // 採用は store の中で「現行が検知の時に見た版・execution・enabled のまま」を確かめる（管理者の操作が先に在れば採用せず次に回す）
        const res = await o.store.mutate([{ op: "upsert", plugin: r.plugin, ifCurrent: { pluginVersion: cur.pluginVersion, execution: cur.execution, enabled: cur.enabled } }]);
        if (res.skipped) { schedule(pid, base); return; }
        log(`${pid} を ${cur.pluginVersion} から ${r.plugin.pluginVersion} に更新した`);
        o.distribution.ensure(r.plugin);
      }
    } catch (e) { fail = e instanceof Error ? e.message : String(e); }
    if (closed) return;
    if (fail === null) { s.lastError = null; s.attempts = 0; schedule(pid, interval); return; }
    s.attempts += 1; s.lastError = fail;
    const delay = Math.min(max, base * 2 ** (s.attempts - 1));
    log(`${pid} の新しい版を採用できない（現行を維持。${Math.round(delay / 1000)} 秒後に再試行）: ${fail}`);
    schedule(pid, delay);
  }

  const sync = (): void => {
    if (closed) return;
    for (const p of o.store.snapshot().plugins) {
      if (!p.enabled || st.has(p.pluginId)) continue;
      st.set(p.pluginId, { pluginId: p.pluginId, lastCheckAt: null, lastError: null, attempts: 0, nextCheckAt: null });
      schedule(p.pluginId, 0); // 起動を待たせない
    }
  };
  sync();
  const off = o.store.onChange(sync);

  return {
    statuses: () => [...st.values()].map((s) => ({ ...s })),
    async checkNow(pid) { const t = timers.get(pid); if (t !== undefined) { clearTimer(t); timers.delete(pid); } if (st.has(pid)) await track(check(pid)); },
    async idle() { while (running.size) await Promise.all([...running]); },
    close() { closed = true; off(); for (const t of timers.values()) clearTimer(t); timers.clear(); },
  };
}
