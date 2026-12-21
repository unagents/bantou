// Center の版の採用と、Center 自身の版別キャッシュの準備（external-plugin-catalog §2.1・§3）。
// - 採用: 追加された配布元から最新互換の安定版を選び、検証できた版だけをカタログ項目にする。取れない・検証に落ちたら失敗（現行を維持）。
// - 準備: 採用した項目の、この host の対象の版を KurocoPort.preparePlugin で非同期に用意し、状態を出す。
// - 取得・展開・manifest の解析は Kuroco（KurocoPort）が行う。ここは info を受けて版を選び、カタログ項目にするだけ。
import { settingValueProblem, SETTINGS_SCHEMA_VERSION, SUPPORTED_CONTRACT_VERSION, isCompatibleContract, hostTarget, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import type { KurocoPort, PluginInfo } from "./kuroco-port.ts";

export type PluginPrepState = { state: "preparing" | "ready" | "failed"; version: string; error: string | null };

export interface CenterPluginDistribution {
  /** plugin-catalog-admin の adopt に注入する。 */
  adopt(req: { pluginId: string; source: PluginSource }): Promise<CatalogPlugin>;
  /** 準備して待つ（失敗は reject）。plugin-catalog-bootstrap の prepare に渡せる。 */
  prepare(plugin: CatalogPlugin): Promise<void>;
  /** 準備を非同期に始める（待たない・投げない）。 */
  ensure(plugin: CatalogPlugin): void;
  /** その項目（版が同じ時だけ）の準備の状態。まだ何もしていなければ undefined。 */
  status(plugin: { pluginId: string; pluginVersion: string }): PluginPrepState | undefined;
  /** 採用した版の info（Kuroco の preparePlugin が返した、モデル・能力・設定スキーマ）。取れなければ null。 */
  infoOf(plugin: { pluginId: string; pluginVersion: string }): PluginInfo | null;
  /** この host の対象 ID。 */
  target: string;
  /** 採用済みの項目の配布元から、より新しい安定版を検知して検証する（採用はしない）。 */
  discover(plugin: CatalogPlugin): Promise<DiscoverOutcome>;
}

export type DiscoverOutcome =
  | { status: "up-to-date" }
  | { status: "found"; plugin: CatalogPlugin; info: PluginInfo }
  /** 一覧が取れない・全候補が検証に落ちた・設定スキーマの版が未対応。現行を維持する。 */
  | { status: "keep-current"; reason: string };

/** 版を替える時の実行設定: 新しい版の設定スキーマで正しい今の値は保ち、新しいキーは既定値、消えたキーは落とす。 */
export function carrySettings(old: Record<string, unknown>, schema: PluginInfo["settings"]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const f of schema.fields) {
    const v = old[f.key];
    out[f.key] = v !== undefined && settingValueProblem(f, v) === null ? (v as string | number | boolean) : f.default;
  }
  return out;
}

export interface CenterDistributionOptions {
  /** Kuroco の口（仕様 §2）。 */
  kuroco: KurocoPort;
  /** test 用。既定は hostTarget()。 */
  target?: string;
  log?: (m: string) => void;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const parts = (v: string): number[] => STABLE.exec(v)!.slice(1).map(Number);
const newer = (a: string, b: string): number => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i]! - x[i]!; return 0; };

const modesOf = (m: PluginInfo): ("interactive" | "worker")[] =>
  ([m.capabilities.interactive ? "interactive" : null, m.capabilities.worker ? "worker" : null].filter(Boolean)) as ("interactive" | "worker")[];

export function createCenterPluginDistribution(o: CenterDistributionOptions): CenterPluginDistribution {
  const kuroco = o.kuroco;
  const target = o.target ?? hostTarget();
  const states = new Map<string, PluginPrepState>();
  const infos = new Map<string, PluginInfo>();
  const key = (p: { pluginId: string; pluginVersion: string }): string => `${p.pluginId}@${p.pluginVersion}`;
  const msg = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return `${typeof c === "string" ? c + ": " : ""}${e instanceof Error ? e.message : String(e)}`; };

  const prepare = async (plugin: CatalogPlugin): Promise<void> => {
    const version = plugin.pluginVersion;
    const art = plugin.artifacts.find((a) => a.target === target);
    // この host の対象が無い版（Server だけが動かす対象の版）は準備しない。理由を状態に出す。
    if (!art) {
      const error = `この host の対象（${target}）が無い版（対象: ${[...new Set(plugin.artifacts.map((a) => a.target))].join(", ")}）`;
      states.set(plugin.pluginId, { state: "failed", version, error });
      throw new Error(error);
    }
    states.set(plugin.pluginId, { state: "preparing", version, error: null });
    try {
      const r = await kuroco.preparePlugin({ source: plugin.source, version, target, expectedDigest: art.sha256, pluginId: plugin.pluginId });
      const why = infoProblem(r.info, plugin.pluginId, version);
      if (why) throw new Error(`info を採用できない（${why}）`);
      infos.set(key(plugin), r.info);
      states.set(plugin.pluginId, { state: "ready", version, error: null });
    } catch (e) {
      const error = msg(e);
      states.set(plugin.pluginId, { state: "failed", version, error });
      o.log?.(`${plugin.pluginId}@${version} を準備できない: ${error}`);
      throw new Error(error);
    }
  };

  /** info の検証（pick と prepare で共通）。通れば null、落ちれば理由。 */
  const infoProblem = (i: PluginInfo, pluginId: string, version: string): string | null =>
    i.pluginId !== pluginId ? "pluginId が違う"
    : i.version !== version ? "版が違う"
    : !isCompatibleContract(i.contractVersion, SUPPORTED_CONTRACT_VERSION) ? `契約の版 ${i.contractVersion} は未対応`
    : i.settings.schemaVersion !== SETTINGS_SCHEMA_VERSION ? `設定スキーマの版 ${String(i.settings.schemaVersion)} は未対応`
    : !i.artifacts.length ? "成果物が無い"
    : null;

  /** 版の候補（新しい安定版から）を準備して info を検証し、最初に通った物を返す。通らなければ理由。 */
  async function pick(source: PluginSource, pluginId: string, above: string | null): Promise<{ ok: true; info: PluginInfo } | { ok: false; upToDate: boolean; reason: string }> {
    let versions: string[];
    try {
      const ins = await kuroco.inspectSource(source);
      versions = ins.versions.filter((v) => v.pluginId === pluginId && STABLE.test(v.version)).map((v) => v.version);
    } catch (e) { return { ok: false, upToDate: false, reason: msg(e) }; }
    const all = [...new Set(versions)].sort(newer);
    const cand = above === null ? all : all.filter((v) => newer(v, above) < 0);
    if (!cand.length) return { ok: false, upToDate: above !== null && all.length > 0, reason: "採用できる安定版が無い" };
    const rejected: string[] = [];
    for (const version of cand) {
      try {
        const r = await kuroco.preparePlugin({ source, version, target, pluginId });
        const i = r.info;
        const why = infoProblem(i, pluginId, version);
        if (why) { rejected.push(`${version}: ${why}`); continue; }
        infos.set(key({ pluginId, pluginVersion: version }), i);
        return { ok: true, info: i };
      } catch (e) { rejected.push(`${version}: ${msg(e)}`); }
    }
    return { ok: false, upToDate: false, reason: rejected.join("; ") };
  }

  return {
    target,
    prepare,
    async discover(cur) {
      const r = await pick(cur.source, cur.pluginId, cur.pluginVersion);
      if (!r.ok) return r.upToDate ? { status: "up-to-date" } : { status: "keep-current", reason: r.reason };
      const m = r.info;
      const keep = cur.execution.modes.filter((x) => modesOf(m).includes(x));
      const plugin: CatalogPlugin = {
        pluginId: m.pluginId, enabled: cur.enabled, source: cur.source, pluginVersion: m.version, contractVersion: m.contractVersion,
        artifacts: m.artifacts,
        execution: { ...cur.execution, modes: keep.length ? keep : modesOf(m).length ? modesOf(m) : ["worker"], settingsSchemaVersion: m.settings.schemaVersion, settings: carrySettings(cur.execution.settings as Record<string, unknown>, m.settings) },
      };
      return { status: "found", plugin, info: m };
    },
    ensure(plugin) { void prepare(plugin).catch(() => {}); },
    status(p) { const s = states.get(p.pluginId); return s && s.version === p.pluginVersion ? { ...s } : undefined; },
    infoOf(p) { return infos.get(key(p)) ?? null; },
    async adopt({ pluginId, source }) {
      const r = await pick(source, pluginId, null);
      if (!r.ok) throw new Error(`${pluginId} を採用できない（${r.reason}）`);
      const m = r.info;
      const modes = modesOf(m);
      const settings = Object.fromEntries(m.settings.fields.map((f) => [f.key, f.default]));
      return {
        pluginId: m.pluginId, enabled: true, source, pluginVersion: m.version, contractVersion: m.contractVersion,
        artifacts: m.artifacts,
        execution: { modes: modes.length ? modes : ["worker"], startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS, settingsSchemaVersion: m.settings.schemaVersion, settings },
      };
    },
  };
}
