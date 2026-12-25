import { dirname, join } from "node:path";
import { CATALOG_REASON_MAX_LENGTH, isCatalogEntry, type CatalogEntry, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import { kuroco } from "@kuroco/runtime";
import type { CatalogCopy } from "./catalog-store";

/**
 * 事前配置（#84）。適用したカタログの enabled の項目ごとに、この Server の対象に合う artifacts の行の archive を Kuroco の loadAgent で配置する。
 * 取得・SHA-256 の照合・展開・manifest の解釈・登録は Kuroco。Bantou は採用版の行を選び、archive の URL を作って呼ぶだけ（プラグインのコードは実行しない）。資格は渡さない。
 * 配置先は <workspace>/.kuroco（loadAgent の baseDir = workspace）。旧 <workspace>/plugin-store には触らない（移行・削除しない）。
 * loadAgent は実際に登録するので、採用版以外（新版の先取り・配布元の下見）には使わない。別の archive で登録済みの名前は Kuroco が断り、その理由を failed にそのまま出す（上書き・removeAgent はしない）。
 */
export const PLUGIN_STORE_DIR = "plugin-store";
export const pluginStoreRoot = (workspace: string): string => join(workspace, PLUGIN_STORE_DIR);

/** 日次の先取り（#84）。起動の後の 1 回の待ち。固定 SDK では先取りが未対応なので今は使わない（値は残す）。 */
export const PREFETCH_STARTUP_DELAY_MS = 60_000;
export const PREFETCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 固定 SDK（@kuroco/runtime 0.1.0-rc.2）での先取りの扱い。廃止の決定ではなく、この候補での明示の未対応。 */
export const PREFETCH_UNSUPPORTED_REASON = "新版の先取りは未対応（固定 SDK には登録を伴わない取得・版一覧の照会が無い。loadAgent は実登録するので先取りには使わない）";

/** 先取りで置いた新版（メモリのみ。採用版・カタログ・catalog-state は変えない）。固定 SDK では常に空。 */
export interface PrefetchedVersion { pluginId: string; pluginVersion: string; sourceUrl: string; at: number }

/** カタログの artifacts の行の対象。 */
export type Target = CatalogEntry["artifacts"][number]["target"];

/**
 * 採用版の配置の識別（メモリのみ。保存・送信しない）。Kuroco の配置は <baseDir>/.kuroco/agents/<sha256>。
 * agent 名は archive の中身で決まり、pluginId からは分からないので持たない。
 */
export interface PlacedArtifact { pluginId: string; pluginVersion: string; sha256: string; archiveUrl: string; baseDir: string }

/** この file が使う Kuroco の口（static の kuroco が満たす）。 */
export interface KurocoLoader {
  loadAgent(url: string, options?: { sha256?: string; baseDir?: string }): Promise<void>;
}

export interface CatalogPreparer {
  /** コピーの enabled の項目を準備に回す（待たない）。 */
  reconcile(copy: CatalogCopy): void;
  /** コピーの enabled の項目の今の状態。 */
  states(copy: CatalogCopy): PluginPrepareState[];
  onChange(fn: () => void): void;
  stop(): void;
  /** 今の採用版で配置が済んだ物（メモリのみ。#85 の起動が使う）。採用版が変わったら、新しい版の配置が済むまで undefined。 */
  ref(pluginId: string): PlacedArtifact | undefined;
  /** 手元のカタログを空にする（Center が登録から外れた時）。slots・ref も捨てる。配置済みの成果物には触らない。 */
  clear(): void;
  /** 日次の先取り。固定 SDK では未対応（予約せず、未対応を 1 回 log に残す）。 */
  startPrefetch(): void;
  /** 固定 SDK では未対応。何も取得せず空を返す。 */
  prefetchNow(): Promise<PrefetchedVersion[]>;
  /** 固定 SDK では常に空。 */
  prefetched(): PrefetchedVersion[];
}

export interface CatalogPreparerDeps {
  /** <workspace>/plugin-store（旧 store の場所。触らない）。この親（workspace）を Kuroco の baseDir にし、<workspace>/.kuroco に配置する。 */
  storeDir: string;
  target?: Target;
  /** Kuroco の差し替え（テスト）。既定は @kuroco/runtime の kuroco。 */
  sdk?: KurocoLoader;
  schedule?: (fn: () => void, ms: number) => () => void;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: (msg: string) => void;
}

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

/** この Server の対象（runtime は node）。 */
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
  return e.artifacts.find((a) => targetFits(host, a.target));
}

/** artifactId は版一覧の archive の文字列のまま（相対か https の絶対）。相対は版一覧の URL から引く。 */
export function resolveArchiveUrl(sourceUrl: string, artifactId: string): string | undefined {
  try { return new URL(artifactId, sourceUrl).href; } catch { return undefined; }
}

/** https・userinfo 無し・許す origin のどれかに一致（旧 agent-bridge の kuroco/host と同じ規則）。 */
export function isAllowedSourceUrl(url: string, allowedOrigins: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return false;
  // 文字列としての userinfo（空の "https://@host/" も含む）を断る
  if (/^https:\/\/[^/?#]*@/i.test(url)) return false;
  return allowedOrigins.some((o) => { try { return new URL(o).origin === u.origin; } catch { return false; } });
}

const cap = (text: string): string => (text.length > CATALOG_REASON_MAX_LENGTH ? `${text.slice(0, CATALOG_REASON_MAX_LENGTH - 1)}…` : text);
/** Kuroco のエラーの category/code をそのまま理由にする（作り直さない）。 */
export function prepareFailureReason(e: unknown): string {
  const x = e as { category?: unknown; code?: unknown; message?: unknown };
  const tags = [x?.category, x?.code].filter((t): t is string => typeof t === "string");
  const head = tags.length > 0 ? `${tags.join("/")}: ` : "";
  const msg = typeof x?.message === "string" ? x.message : String(e);
  return cap(`準備失敗（${head}${msg}）`.replace(/(https?:\/\/)[^/\s@]*@/g, "$1"));
}

interface Slot { entry: CatalogEntry; key: string; state: PluginPrepareState; failures: number; cancel?: () => void }

export function createCatalogPreparer(d: CatalogPreparerDeps): CatalogPreparer {
  const schedule = d.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  const base = d.backoffBaseMs ?? 60_000;
  const max = d.backoffMaxMs ?? 60 * 60_000;
  const target = d.target ?? hostTarget();
  const sdk: KurocoLoader = d.sdk ?? kuroco;
  /** Kuroco の配置先の親（workspace）。配置は <baseDir>/.kuroco。 */
  const baseDir = dirname(d.storeDir);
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
  const slots = new Map<string, Slot>();
  /** 合流: 同じ（pluginId・版・対象・sha256・配布元）の配置は 1 件。 */
  const inflight = new Map<string, Promise<void>>();
  /** loadAgent は登録簿を書き換えるので 1 件ずつ呼ぶ。 */
  let chain: Promise<void> = Promise.resolve();
  const refs = new Map<string, PlacedArtifact>();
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
    const url = resolveArchiveUrl(e.source.url, art.artifactId);
    if (url === undefined || !isAllowedSourceUrl(url, allowedOrigins())) {
      // カタログが変わるまで結果は同じなので再試行しない。Kuroco は呼ばない
      s.state = stateOf(e, "failed", cap("配布元が許可されていない（archive の URL が https でない、またはカタログの配布元の origin に無い）"));
      notify();
      return;
    }
    s.state = stateOf(e, "preparing");
    let p = inflight.get(s.key);
    if (p === undefined) {
      p = chain.then(() => sdk.loadAgent(url, { sha256: art.sha256, baseDir }));
      chain = p.catch(() => {});
      inflight.set(s.key, p);
      const clear = (): void => { if (inflight.get(s.key) === p) inflight.delete(s.key); };
      p.then(clear, clear);
    }
    void p.then(
      () => {
        if (stopped || !current(s)) return;
        refs.set(e.pluginId, { pluginId: e.pluginId, pluginVersion: e.pluginVersion, sha256: art.sha256, archiveUrl: url, baseDir });
        s.failures = 0;
        s.state = stateOf(e, "ready");
        d.log(`プラグインを準備した: ${e.pluginId}@${e.pluginVersion}`);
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
    return JSON.stringify([e.pluginId, e.pluginVersion, a?.target ?? null, a?.sha256 ?? null, a?.artifactId ?? null, e.source.url]);
  };

  let prefetchNoted = false;

  return {
    reconcile(copy) {
      lastCopy = copy;
      const want = new Map<string, CatalogEntry>();
      for (const e of copy.body.plugins) if (isCatalogEntry(e) && e.enabled) want.set(e.pluginId, e);
      for (const [k, s] of [...slots]) {
        const w = want.get(k);
        // 採用版が変わった・外れた項目の ref は捨てる（ref は今の採用版の配置だけを指す）。配置済みの成果物には触らない
        if (w === undefined || keyOf(w) !== s.key) { dispose(s); slots.delete(k); refs.delete(k); }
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
    },
    onChange: (fn) => void listeners.push(fn),
    stop() { stopped = true; for (const s of slots.values()) dispose(s); },
    ref: (id) => { const r = refs.get(id); return r === undefined ? undefined : { ...r }; },
    startPrefetch() {
      if (prefetchNoted || stopped) return;
      prefetchNoted = true;
      d.log(PREFETCH_UNSUPPORTED_REASON);
    },
    prefetchNow: async () => [],
    prefetched: () => [],
  };
}
