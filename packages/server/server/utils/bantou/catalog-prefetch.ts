import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { fileReadConfig, selectNewerStable, type ReadConfigProvider, type VersionCache } from "@agent-hand/bantou-agent-bridge/distribution";
import type { CatalogCopy } from "./catalog-store";

/**
 * 新版の先取り（external-plugin-catalog.md §3・§4 末尾、#84）。カタログの rev の日次の照会とは別の工程。
 * 手元のコピーの enabled の項目の配布元（コピーに在る物だけ。独自の配布元の設定は持たない）を、おおむね 24 時間ごとに
 * selectNewerStable で見て、見つかった版を VersionCache へ置く（準備だけ）。
 * - 採用版・コピー・catalog-state・Worker の起動の解決（resolve）には一切触れない。「採用」として Center に出さない。
 * - 結果は別の状態（states()）とログだけに持つ。
 * - 失敗は項目ごとのバックオフ。起動を待たせない。stop で止まる。失敗しても現行版・設定・稼働中 Worker に影響しない。
 * - 同一版の並行取得のまとめ・原子的な公開は、採用版の準備と共有する VersionCache の仕事。
 */
export const PREFETCH_TMP_DIR = "plugin-prefetch-tmp";
export const PREFETCH_DAILY_MS = 24 * 60 * 60 * 1000;

export type PrefetchState =
  | { pluginId: string; state: "prefetched"; version: string }
  | { pluginId: string; state: "up-to-date" }
  | { pluginId: string; state: "failed"; reason: string };

export interface CatalogPrefetcher {
  /** 日次の確認を始める（初回は initialDelayMs 後。待たない）。 */
  start(): void;
  stop(): void;
  /** 今すぐ 1 巡する（テスト・手動用）。終わりを待てる。 */
  checkNow(): Promise<void>;
  /** 先取りの結果（採用の状態ではない）。 */
  states(): PrefetchState[];
}

export interface CatalogPrefetcherDeps {
  /** 採用版の準備と共有する VersionCache。 */
  cache: VersionCache;
  /** 手元のコピー（enabled の項目の配布元・採用版を読むだけ）。 */
  copy: () => CatalogCopy | undefined;
  target: string;
  /** discover の一時 dir の親（Server の置き場の中）。 */
  tmpRoot: string;
  credentials?: ReadConfigProvider;
  /** 取得の差し替え（テスト）。 */
  fetch?: Record<string, unknown>;
  schedule?: (fn: () => void, ms: number) => () => void;
  intervalMs?: number;
  initialDelayMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: (msg: string) => void;
}

export const prefetchTmpRoot = (workspace: string): string => join(workspace, PREFETCH_TMP_DIR);

export function createCatalogPrefetcher(d: CatalogPrefetcherDeps): CatalogPrefetcher {
  const schedule = d.schedule ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  });
  const interval = d.intervalMs ?? PREFETCH_DAILY_MS;
  const base = d.backoffBaseMs ?? 5 * 60_000;
  const max = d.backoffMaxMs ?? interval;
  const credentials = d.credentials ?? fileReadConfig();
  const results = new Map<string, PrefetchState>();
  const failures = new Map<string, number>();
  const retry = new Map<string, () => void>();
  let cancelNext: (() => void) | undefined;
  let running = false;
  let stopped = false;
  let inRound: Promise<void> | undefined;
  const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  const fail = (p: CatalogPlugin, reason: string): void => {
    const n = (failures.get(p.pluginId) ?? 0) + 1;
    failures.set(p.pluginId, n);
    const wait = Math.min(base * 2 ** (n - 1), max);
    results.set(p.pluginId, { pluginId: p.pluginId, state: "failed", reason });
    d.log(`新版の先取りに失敗: ${p.pluginId}（採用版 ${p.pluginVersion} のまま。${wait}ms 後に再確認）${reason}`);
    retry.get(p.pluginId)?.();
    if (running) {
      retry.set(p.pluginId, schedule(() => {
        retry.delete(p.pluginId);
        void checkOne(p.pluginId).catch((e: unknown) => d.log(`新版の先取りでエラー: ${errText(e)}`));
      }, wait));
    }
  };

  /** コピーの今の項目 1 つを確認する（採用版はコピーの物。変えない）。 */
  const checkOne = async (pluginId: string): Promise<void> => {
    if (stopped) return;
    const p = (d.copy()?.body.plugins as unknown as CatalogPlugin[] | undefined)?.find((x) => x.pluginId === pluginId);
    if (p === undefined || p.enabled !== true || typeof p.pluginVersion !== "string" || p.source === undefined) return;
    try {
      await mkdir(d.tmpRoot, { recursive: true });
      const r = await selectNewerStable(p.source, p.pluginVersion, {
        ...(d.fetch ?? {}), credentials, tmpRoot: d.tmpRoot, pluginId: p.pluginId, requireTarget: d.target,
      } as never);
      if (stopped) return;
      if (r.status === "up-to-date") {
        failures.delete(pluginId);
        results.set(pluginId, { pluginId, state: "up-to-date" });
        return;
      }
      if (r.status === "keep-current") {
        fail(p, `置ける版が無い: ${r.rejected.map((x) => `${x.version} ${x.code}`).join(", ").slice(0, 300)}`);
        return;
      }
      const draft = r.draft;
      const plugin = { ...p, pluginVersion: draft.pluginVersion, contractVersion: draft.contractVersion, artifacts: draft.artifacts } as CatalogPlugin;
      const pr = await d.cache.prepare(plugin, d.target);
      if (stopped) return;
      if (pr.status !== "ready") { fail(p, `${pr.code}: ${pr.reason}`); return; }
      failures.delete(pluginId);
      retry.get(pluginId)?.();
      retry.delete(pluginId);
      results.set(pluginId, { pluginId, state: "prefetched", version: draft.pluginVersion });
      d.log(`新版を先取りした（準備だけ。採用版 ${p.pluginVersion} は変えない）: ${pluginId}@${draft.pluginVersion} target=${d.target}${pr.fetched ? "" : "（取得済み）"}`);
    } catch (e) {
      if (!stopped) fail(p, errText(e));
    }
  };

  const round = async (): Promise<void> => {
    const plugins = (d.copy()?.body.plugins ?? []) as unknown as CatalogPlugin[];
    // バックオフ中の項目はその timer が取り直す
    for (const p of plugins) if (p.enabled === true && !retry.has(p.pluginId)) await checkOne(p.pluginId);
  };
  const checkNow = (): Promise<void> => (inRound ??= round().finally(() => { inRound = undefined; }));
  const planNext = (ms: number): void => {
    if (!running) return;
    cancelNext?.();
    cancelNext = schedule(() => {
      planNext(interval);
      void checkNow().catch((e: unknown) => d.log(`新版の先取りでエラー: ${errText(e)}`));
    }, ms);
  };

  return {
    start() {
      if (running || stopped) return;
      running = true;
      planNext(d.initialDelayMs ?? 5 * 60_000);
    },
    stop() {
      stopped = true;
      running = false;
      cancelNext?.();
      cancelNext = undefined;
      for (const c of retry.values()) c();
      retry.clear();
    },
    checkNow,
    states: () => [...results.values()].map((s) => ({ ...s })),
  };
}
