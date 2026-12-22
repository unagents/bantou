import { join } from "node:path";
import { CATALOG_REASON_MAX_LENGTH, isCatalogEntry, type CatalogEntry, type PluginPrepareState } from "@agent-hand/bantou-protocol";
import { createKurocoPrepareHost, type KurocoHostLogger, type KurocoPrepareHost, type PreparedResult } from "@agent-hand/bantou-agent-bridge/kuroco";
import type { CatalogCopy } from "./catalog-store";

/**
 * 事前配置（#84）。適用したカタログの enabled の項目ごとに、この Server の対象に合う artifacts の行で Kuroco の preparePlugin を呼ぶ。
 * 取得・検証・展開・manifest の解釈は Kuroco。Bantou は呼ぶだけ（プラグインのコードは実行しない）。資格は渡さない。
 * 準備した ref は Server のメモリにだけ置く（保存・送信しない）。同じ（pluginId・版・対象・sha256）の準備は合流する。
 */
export const PLUGIN_STORE_DIR = "plugin-store";
export const pluginStoreRoot = (workspace: string): string => join(workspace, PLUGIN_STORE_DIR);

type Target = Parameters<KurocoPrepareHost["preparePlugin"]>[0]["target"];

export interface CatalogPreparer {
  /** コピーの enabled の項目を準備に回す（待たない）。 */
  reconcile(copy: CatalogCopy): void;
  /** コピーの enabled の項目の今の状態。 */
  states(copy: CatalogCopy): PluginPrepareState[];
  onChange(fn: () => void): void;
  stop(): void;
  /** 準備した ref（メモリのみ。#85 の起動が使う）。 */
  ref(pluginId: string): PreparedResult["ref"] | undefined;
}

export interface CatalogPreparerDeps {
  /** Kuroco の store の親 dir（<workspace>/plugin-store）。origin ごとに下へ分ける。 */
  root: string;
  target?: Target;
  /** 準備側の差し替え（テスト）。origin ごとに作る。 */
  hostFor?: (storeDir: string, origin: string) => KurocoPrepareHost;
  /** テスト用: 隔離 HTTPS の CA を資格の窓口で渡す。本番は渡さない。 */
  credentials?: (url: string) => { ca?: string } | undefined;
  schedule?: (fn: () => void, ms: number) => () => void;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: (msg: string) => void;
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
  return e.artifacts.find((a) => a.target.os === host.os && a.target.cpu === host.cpu && (a.target.libc === undefined || a.target.libc === host.libc) && (a.target.runtime === undefined || a.target.runtime === host.runtime));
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
  const logger: KurocoHostLogger = { warn: (m) => d.log(`kuroco: ${m}`) };
  const hosts = new Map<string, KurocoPrepareHost>();
  const hostFor = (origin: string): KurocoPrepareHost => {
    let h = hosts.get(origin);
    if (h === undefined) {
      const dir = join(d.root, origin.replace(/[^A-Za-z0-9.-]+/g, "_"));
      h = d.hostFor?.(dir, origin) ?? createKurocoPrepareHost({ storeDir: dir, allowedOrigins: [origin], logger, ...(d.credentials !== undefined ? { credentials: d.credentials as never } : {}) });
      hosts.set(origin, h);
    }
    return h;
  };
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
      const origin = new URL(e.source.url).origin;
      p = hostFor(origin).preparePlugin({ source: { versionListUrl: e.source.url }, version: e.pluginVersion, target: art.target as unknown as Target, expectedDigest: art.sha256 });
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

  return {
    reconcile(copy) {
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
    onChange: (fn) => void listeners.push(fn),
    stop() { stopped = true; for (const s of slots.values()) dispose(s); },
    ref: (id) => refs.get(id),
  };
}
