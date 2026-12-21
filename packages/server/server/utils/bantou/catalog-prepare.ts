import { join } from "node:path";
import { CATALOG_REASON_MAX_LENGTH, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { VersionCache, fileReadConfig, type PrepareResult, type ReadConfigProvider } from "@agent-hand/bantou-agent-bridge/distribution";
import type { CatalogCopy } from "./catalog-store";

/**
 * 採用版の準備（external-plugin-catalog.md §3・§4）。適用したカタログの enabled の項目ごとに、この host の対象の採用版を
 * 版別キャッシュ（VersionCache。root = `<workspace>/plugin-cache`）へ非同期で用意し、状態（ready / preparing / failed + 理由）を持つ。
 * - 資格は Server の host の読み取り設定（fileReadConfig）だけ。Center から来た値は使わない。
 * - 失敗は項目ごとのバックオフで再試行。無効化・削除・版の変更で対象から外れた項目は準備しない（置き場の dir は消さない）。
 * - 同一版の並行取得のまとめ・原子的な公開・実行中の版の保護は VersionCache の仕事。
 */
export const PLUGIN_CACHE_DIR = "plugin-cache";

export interface CatalogPreparer {
  /** コピーの enabled の項目を準備に回す（待たない）。同じ（項目・版）の準備中・済みは数え直さない。 */
  reconcile(copy: CatalogCopy): void;
  /** コピーの enabled の項目の今の状態（disabled は含めない）。 */
  states(copy: CatalogCopy): PluginPrepareState[];
  /** 状態が変わった時の通知（準備の完了・失敗）。 */
  onChange(fn: () => void): void;
  stop(): void;
  /** 採用版の準備が使う VersionCache（新版の先取りと共有し、同一版の並行取得を 1 件にまとめる）。 */
  cache?(): VersionCache;
}

export interface CatalogPreparerDeps {
  /** VersionCache の root（<workspace>/plugin-cache）。 */
  root: string;
  /** この host の対象 ID（agent-bridge の targetId の決め方）。 */
  target: string;
  /** 読み取り資格の取り方。既定は fileReadConfig()。 */
  credentials?: ReadConfigProvider;
  /** 取得の差し替え（テスト）。 */
  fetch?: Record<string, unknown>;
  schedule?: (fn: () => void, ms: number) => () => void;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: (msg: string) => void;
}

/** この host の対象 ID（`<platform>-<arch>`、linux は -gnu / -musl）。 */
export function hostTargetId(): string {
  const { platform, arch } = process;
  if (platform !== "linux") return `${platform}-${arch}`;
  const rep = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return `${platform}-${arch}-${rep?.header?.glibcVersionRuntime ? "gnu" : "musl"}`;
}

const LABEL: Record<string, string> = {
  "no-artifact": "対象非対応",
  "http-error": "取得失敗",
  "version-mismatch": "取得失敗",
  "url-not-allowed": "取得失敗",
  "too-large": "取得失敗",
  "metadata-invalid": "取得失敗",
  "credentials-invalid": "認証無し",
  "integrity-mismatch": "検証失敗",
  "sha256-mismatch": "検証失敗",
  "archive-invalid": "検証失敗",
  "manifest-invalid": "検証失敗",
};
const AUTH_STATUS = /returned (401|403)\b/;

/** agent-bridge の error の code → 状態の reason（資格は error 側で scrub 済み）。 */
export function prepareFailureReason(code: string, reason: string): string {
  const label = AUTH_STATUS.test(reason) ? "認証無し" : (LABEL[code] ?? "準備失敗");
  const text = `${label}（${code}）: ${reason}`;
  return text.length > CATALOG_REASON_MAX_LENGTH ? `${text.slice(0, CATALOG_REASON_MAX_LENGTH - 1)}…` : text;
}

interface Slot {
  plugin: CatalogPlugin;
  state: PluginPrepareState;
  failures: number;
  cancel?: () => void;
}

export function createCatalogPreparer(d: CatalogPreparerDeps): CatalogPreparer {
  const schedule = d.schedule ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  });
  const base = d.backoffBaseMs ?? 60_000;
  const max = d.backoffMaxMs ?? 60 * 60_000;
  const credentials = d.credentials ?? fileReadConfig();
  let cache: VersionCache | undefined;
  const getCache = (): VersionCache => (cache ??= new VersionCache(d.root, { fetch: { ...(d.fetch ?? {}), credentials } as never }));
  const slots = new Map<string, Slot>();
  const listeners: (() => void)[] = [];
  let stopped = false;
  const notify = (): void => { for (const f of listeners) f(); };
  const key = (p: { pluginId: string }): string => p.pluginId;

  const dispose = (s: Slot): void => { s.cancel?.(); s.cancel = undefined; };
  const current = (s: Slot): boolean => slots.get(key(s.plugin)) === s;

  const run = (s: Slot): void => {
    s.cancel = undefined;
    s.state = { pluginId: s.plugin.pluginId, pluginVersion: s.plugin.pluginVersion, state: "preparing" };
    void (async () => {
      let r: PrepareResult;
      try { r = await getCache().prepare(s.plugin, d.target); }
      catch (e) { r = { status: "failed", pluginId: s.plugin.pluginId, version: s.plugin.pluginVersion, target: d.target, code: "cache-error", reason: e instanceof Error ? e.message : String(e) }; }
      if (stopped || !current(s)) return; // 外れた項目の結果は捨てる（置き場には触らない）
      if (r.status === "ready") {
        s.failures = 0;
        s.state = { pluginId: s.plugin.pluginId, pluginVersion: s.plugin.pluginVersion, state: "ready" };
        d.log(`プラグインを準備した: ${s.plugin.pluginId}@${s.plugin.pluginVersion} target=${d.target}${r.fetched ? "" : "（取得済み）"}`);
      } else {
        s.failures += 1;
        const wait = Math.min(base * 2 ** (s.failures - 1), max);
        s.state = { pluginId: s.plugin.pluginId, pluginVersion: s.plugin.pluginVersion, state: "failed", reason: prepareFailureReason(r.code, r.reason) };
        d.log(`プラグインの準備に失敗: ${s.plugin.pluginId}@${s.plugin.pluginVersion} ${r.code}（${wait}ms 後に再試行）`);
        s.cancel = schedule(() => { if (!stopped && current(s)) run(s); }, wait);
      }
      notify();
    })();
  };

  return {
    reconcile(copy) {
      const want = new Map<string, CatalogPlugin>();
      for (const e of copy.body.plugins) {
        const p = e as unknown as CatalogPlugin;
        if (p.enabled === true && typeof p.pluginVersion === "string" && Array.isArray(p.artifacts)) want.set(key(p), p);
      }
      for (const [k, s] of [...slots]) {
        const w = want.get(k);
        if (w === undefined || w.pluginVersion !== s.plugin.pluginVersion || JSON.stringify(w.artifacts) !== JSON.stringify(s.plugin.artifacts) || JSON.stringify(w.source) !== JSON.stringify(s.plugin.source)) {
          dispose(s);
          slots.delete(k);
        }
      }
      for (const [k, p] of want) {
        if (slots.has(k) || stopped) continue;
        const s: Slot = { plugin: p, failures: 0, state: { pluginId: p.pluginId, pluginVersion: p.pluginVersion, state: "preparing" } };
        slots.set(k, s);
        run(s);
      }
    },
    states(copy) {
      const out: PluginPrepareState[] = [];
      for (const e of copy.body.plugins) {
        const s = slots.get(e.pluginId);
        if (s !== undefined) out.push({ ...s.state });
      }
      return out;
    },
    cache: getCache,
    onChange: (fn) => void listeners.push(fn),
    stop() {
      stopped = true;
      for (const s of slots.values()) dispose(s);
    },
  };
}

export const pluginCacheRoot = (workspace: string): string => join(workspace, PLUGIN_CACHE_DIR);
