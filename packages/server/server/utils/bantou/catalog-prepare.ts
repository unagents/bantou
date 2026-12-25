import { join } from "node:path";
import { CATALOG_REASON_MAX_LENGTH, isCatalogEntry, type CatalogEntry, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import { buildKurocoOptions, createKurocoPrepareHost, isAllowedSourceUrl, type KurocoPrepareHost, type PreparedResult } from "@agent-hand/bantou-agent-bridge/kuroco";
import type { AvailableVersion, Target } from "@kuroco/contract";
import { createKuroco } from "@kuroco/runtime";
import type { CatalogCopy } from "./catalog-store";

/**
 * 事前配置（#84）。適用したカタログの enabled の項目ごとに、この Server の対象に合う artifacts の行で Kuroco の preparePlugin を呼ぶ。
 * 取得・検証・展開・manifest の解釈は Kuroco。Bantou は呼ぶだけ（プラグインのコードは実行しない）。資格は渡さない。
 * 準備した ref は Server のメモリにだけ置く（保存・送信しない）。同じ（pluginId・版・対象・sha256）の準備は合流する。
 */
export const PLUGIN_STORE_DIR = "plugin-store";
export const pluginStoreRoot = (workspace: string): string => join(workspace, PLUGIN_STORE_DIR);

/** 日次の先取り（#84）。起動の後の 1 回の待ち。 */
export const PREFETCH_STARTUP_DELAY_MS = 60_000;
export const PREFETCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 先取りで置いた新版（メモリのみ。採用版・カタログ・catalog-state は変えない）。 */
export interface PrefetchedVersion { pluginId: string; pluginVersion: string; sourceUrl: string; at: number }

export interface CatalogPreparer {
  /** コピーの enabled の項目を準備に回す（待たない）。 */
  reconcile(copy: CatalogCopy): void;
  /** コピーの enabled の項目の今の状態。 */
  states(copy: CatalogCopy): PluginPrepareState[];
  onChange(fn: () => void): void;
  stop(): void;
  /** 準備した ref（メモリのみ。#85 の起動が使う）。 */
  ref(pluginId: string): PreparedResult["ref"] | undefined;
  /** 手元のカタログを空にする（Center が登録から外れた時）。slots・ref・先取りも捨てる。配置済みの成果物には触らない。 */
  clear(): void;
  /** 日次（と起動の後の 1 回）の先取りを始める。 */
  startPrefetch(): void;
  /** 今すぐ 1 回（テスト・手動）。置いた物を返す。失敗は今の配置を壊さず、次の日次で再試行。 */
  prefetchNow(): Promise<PrefetchedVersion[]>;
  /** 先取りで置いた新版（採用版とは別）。 */
  prefetched(): PrefetchedVersion[];
}

export interface CatalogPreparerDeps {
  /** Kuroco の store の dir（<workspace>/plugin-store）。Server に 1 つ。 */
  storeDir: string;
  target?: Target;
  /** 準備側の差し替え（テスト）。 */
  host?: KurocoPrepareHost;
  now?: () => number;
  prefetchStartupDelayMs?: number;
  prefetchIntervalMs?: number;
  /** テスト用: 隔離 HTTPS の CA を資格の窓口で渡す。本番は渡さない。 */
  credentials?: (url: string) => { ca?: string } | undefined;
  schedule?: (fn: () => void, ms: number) => () => void;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: (msg: string) => void;
  /** 採用版の準備が ready になった時に呼ぶ（この Server の対象に合う行）。SDK の台帳への配置に使う（#82）。投げても準備の状態は変えない。 */
  onReady?: (r: CatalogReady) => void;
}

export interface CatalogReady { entry: CatalogEntry; artifact: CatalogEntry["artifacts"][number] }

/** 行の対象がこの Server に合うか（libc・runtime は行が指定した時だけ照合）。 */
export function targetFits(host: Target, row: Target): boolean {
  return row.os === host.os && row.cpu === host.cpu && (row.libc === undefined || row.libc === host.libc) && (row.runtime === undefined || row.runtime === host.runtime);
}

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const parts = (v: string): number[] | undefined => { const m = STABLE.exec(v); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined; };
function cmpStable(a: string, b: string): number {
  const x = parts(a) ?? [0, 0, 0], y = parts(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}
/** 安定版（prerelease・build 無し）で、今の採用版より新しい。採用版が安定版でなければ数値の比較ができないので先取りしない。 */
export function stableNewer(candidate: string, adopted: string): boolean {
  return parts(candidate) !== undefined && parts(adopted) !== undefined && cmpStable(candidate, adopted) > 0;
}

/** この Server の Kuroco の Target（runtime は node）。 */
export function hostTarget(): Target {
  const t: Record<string, unknown> = { os: process.platform, cpu: process.arch, runtime: "node" };
  if (process.platform === "linux") {
    const rep = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
    t.libc = rep?.header?.glibcVersionRuntime ? "glibc" : "musl";
  }
  return t as unknown as Target;
}

/** artifacts から、この Server の対象に合う行。libc・runtime は行が指定した時だけ照合する。 */
export function pickArtifact(e: CatalogEntry, host: Target): CatalogEntry["artifacts"][number] | undefined {
  return e.artifacts.find((a) => targetFits(host, a.target as unknown as Target));
}

const cap = (text: string): string => (text.length > CATALOG_REASON_MAX_LENGTH ? `${text.slice(0, CATALOG_REASON_MAX_LENGTH - 1)}…` : text);
/** Kuroco のエラーの category/code をそのまま理由にする（作り直さない）。 */
export function prepareFailureReason(e: unknown): string {
  const x = e as { category?: unknown; code?: unknown; message?: unknown };
  const head = typeof x?.category === "string" ? `${x.category}${typeof x.code === "string" ? `/${x.code}` : ""}: ` : "";
  const msg = typeof x?.message === "string" ? x.message : String(e);
  return cap(`準備失敗（${head}${msg}）`.replace(/(https?:\/\/)[^/\s@]*@/g, "$1"));
}

interface Slot { entry: CatalogEntry; key: string; state: PluginPrepareState; failures: number; cancel?: () => void }

export function createCatalogPreparer(d: CatalogPreparerDeps): CatalogPreparer {
  const schedule = d.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  const base = d.backoffBaseMs ?? 60_000;
  const max = d.backoffMaxMs ?? 60 * 60_000;
  const target = d.target ?? hostTarget();
  const now = d.now ?? Date.now;
  /** 最後に適用したカタログのコピー。許す配布元はこの全 entry の source の origin を呼び出しごとに引く。 */
  let lastCopy: CatalogCopy | undefined;
  const allowedOrigins = (): string[] => {
    const out = new Set<string>();
    for (const e of lastCopy?.body.plugins ?? []) {
      if (!isCatalogEntry(e)) continue;
      try { const u = new URL(e.source.url); if (u.protocol === "https:" && u.username === "" && u.password === "") out.add(u.origin); } catch { /* 不正な URL は許さない */ }
    }
    return [...out];
  };
  /** Kuroco の instance は Server に 1 つ（store・ロードキャッシュ・実行管理を持つ）。 */
  const host: KurocoPrepareHost = d.host ?? (() => {
    const log = (m: string): void => d.log(`kuroco: ${m}`);
    const options = buildKurocoOptions({ storeDir: d.storeDir, allowedOrigins: [], logger: { warn: log, error: log } });
    options.resolveSourceAccess = async (url: string) => {
      if (!isAllowedSourceUrl(url, allowedOrigins())) return { allowed: false };
      const cred = await d.credentials?.(url);
      return { allowed: true, ...(cred ?? {}) };
    };
    return createKurocoPrepareHost({ storeDir: d.storeDir, allowedOrigins: [] }, createKuroco(options));
  })();
  const slots = new Map<string, Slot>();
  /** 合流: 同じ（pluginId・版・対象・sha256）の準備は 1 件。 */
  const inflight = new Map<string, Promise<PreparedResult>>();
  const refs = new Map<string, PreparedResult["ref"]>();
  const listeners: (() => void)[] = [];
  let stopped = false;
  const notify = (): void => { for (const f of listeners) f(); };
  const current = (s: Slot): boolean => slots.get(s.entry.pluginId) === s;
  const dispose = (s: Slot): void => { s.cancel?.(); s.cancel = undefined; };
  const stateOf = (e: CatalogEntry, state: PluginPrepareState["state"], reason?: string): PluginPrepareState =>
    ({ pluginId: e.pluginId, pluginVersion: e.pluginVersion, state, ...(reason !== undefined ? { reason } : {}) });

  const run = (s: Slot): void => {
    s.cancel = undefined;
    const e = s.entry;
    const art = pickArtifact(e, target);
    if (art === undefined) {
      s.state = stateOf(e, "failed", cap("対象非対応（この Server の対象に合う artifacts の行が無い）"));
      notify();
      return;
    }
    s.state = stateOf(e, "preparing");
    let p = inflight.get(s.key);
    if (p === undefined) {
      p = host.preparePlugin({ source: { versionListUrl: e.source.url }, version: e.pluginVersion, target: art.target as unknown as Target, expectedDigest: art.sha256 });
      inflight.set(s.key, p);
      const clear = (): void => { if (inflight.get(s.key) === p) inflight.delete(s.key); };
      p.then(clear, clear);
    }
    void p.then(
      (r) => {
        if (stopped || !current(s)) return;
        refs.set(e.pluginId, r.ref);
        s.failures = 0;
        s.state = stateOf(e, "ready");
        d.log(`プラグインを準備した: ${e.pluginId}@${e.pluginVersion}`);
        try { d.onReady?.({ entry: e, artifact: art }); } catch (x) { d.log(`ready の通知に失敗: ${e.pluginId}@${e.pluginVersion}（${x instanceof Error ? x.message : String(x)}）`); }
        notify();
      },
      (err: unknown) => {
        if (stopped || !current(s)) return;
        s.failures += 1;
        const wait = Math.min(base * 2 ** (s.failures - 1), max);
        s.state = stateOf(e, "failed", prepareFailureReason(err));
        d.log(`プラグインの準備に失敗: ${e.pluginId}@${e.pluginVersion}（${wait}ms 後に再試行）`);
        s.cancel = schedule(() => { if (!stopped && current(s)) run(s); }, wait);
        notify();
      },
    );
  };

  const keyOf = (e: CatalogEntry): string => {
    const a = pickArtifact(e, target);
    return JSON.stringify([e.pluginId, e.pluginVersion, a?.target ?? null, a?.sha256 ?? null, e.source.url]);
  };

  // ---- 日次の新版の先取り: 置くだけ。カタログ・採用版・catalog-state は変えない ----
  const prefetchedMap = new Map<string, PrefetchedVersion>();
  const prefetchInflight = new Map<string, Promise<PreparedResult>>();
  /** clear の度に 1 つ上げる世代。先取りの途中で clear されたら、終わっても書き戻さない。 */
  let prefetchGen = 0;
  let prefetchStarted = false;
  let cancelPrefetch: (() => void) | undefined;
  const prefetchEntry = async (e: CatalogEntry): Promise<PrefetchedVersion | undefined> => {
    const gen = prefetchGen;
    const versions = await host.inspectSource({ versionListUrl: e.source.url });
    const cands = versions.filter((v: AvailableVersion) => v.pluginIds.includes(e.pluginId) && targetFits(target, v.target) && stableNewer(v.version, e.pluginVersion));
    cands.sort((a, b) => cmpStable(b.version, a.version));
    const best = cands[0];
    if (best === undefined) return undefined;
    const k = JSON.stringify([e.pluginId, best.version, best.target, best.sha256, e.source.url]);
    let p = prefetchInflight.get(k);
    if (p === undefined) {
      p = host.preparePlugin({ source: { versionListUrl: e.source.url }, version: best.version, target: best.target, expectedDigest: best.sha256 });
      prefetchInflight.set(k, p);
      const clear = (): void => { if (prefetchInflight.get(k) === p) prefetchInflight.delete(k); };
      p.then(clear, clear);
    }
    await p;
    if (gen !== prefetchGen) return undefined;
    const r: PrefetchedVersion = { pluginId: e.pluginId, pluginVersion: best.version, sourceUrl: e.source.url, at: now() };
    prefetchedMap.set(e.pluginId, r);
    d.log(`新版を先取りした: ${e.pluginId}@${best.version}`);
    return r;
  };
  const prefetchNow = async (): Promise<PrefetchedVersion[]> => {
    const out: PrefetchedVersion[] = [];
    if (stopped) return out;
    const entries = (lastCopy?.body.plugins ?? []).filter((e): e is CatalogEntry => isCatalogEntry(e) && e.enabled);
    await Promise.all(entries.map(async (e) => {
      try { const r = await prefetchEntry(e); if (r !== undefined) out.push(r); }
      catch (err) { d.log(`新版の先取りに失敗（次の日次でやり直す）: ${e.pluginId}: ${prepareFailureReason(err)}`); }
    }));
    return out;
  };

  return {
    reconcile(copy) {
      lastCopy = copy;
      const want = new Map<string, CatalogEntry>();
      for (const e of copy.body.plugins) if (isCatalogEntry(e) && e.enabled) want.set(e.pluginId, e);
      for (const [k, s] of [...slots]) {
        const w = want.get(k);
        if (w === undefined || keyOf(w) !== s.key) { dispose(s); slots.delete(k); if (w === undefined) refs.delete(k); }
      }
      for (const [k, e] of want) {
        if (slots.has(k) || stopped) continue;
        const s: Slot = { entry: e, key: keyOf(e), failures: 0, state: stateOf(e, "preparing") };
        slots.set(k, s);
        run(s);
      }
    },
    states(copy) {
      const out: PluginPrepareState[] = [];
      for (const e of copy.body.plugins) { const s = slots.get(e.pluginId); if (s !== undefined) out.push({ ...s.state }); }
      return out;
    },
    clear() {
      lastCopy = undefined;
      for (const s of slots.values()) dispose(s);
      slots.clear();
      refs.clear();
      prefetchedMap.clear();
      prefetchGen++;
    },
    onChange: (fn) => void listeners.push(fn),
    stop() { stopped = true; cancelPrefetch?.(); cancelPrefetch = undefined; for (const s of slots.values()) dispose(s); },
    ref: (id) => refs.get(id),
    startPrefetch() {
      if (prefetchStarted || stopped) return;
      prefetchStarted = true;
      const loop = (ms: number): void => {
        cancelPrefetch = schedule(() => { void prefetchNow().catch(() => {}).finally(() => { if (!stopped) loop(d.prefetchIntervalMs ?? PREFETCH_INTERVAL_MS); }); }, ms);
      };
      loop(d.prefetchStartupDelayMs ?? PREFETCH_STARTUP_DELAY_MS);
    },
    prefetchNow,
    prefetched: () => [...prefetchedMap.values()].map((x) => ({ ...x })),
  };
}
