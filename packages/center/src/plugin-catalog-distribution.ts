// Center の版の採用と、Center 自身の版別キャッシュの準備（external-plugin-catalog §2.1・§3）。
// - 採用: 追加された配布元から最新互換の安定版を選び、検証できた版だけをカタログ項目にする。取れない・検証に落ちたら失敗（現行を維持）。
// - 準備: 採用した項目の、この host の対象の版を VersionCache（Center の state dir の下）で非同期に用意し、状態を出す。
// - モデルと設定スキーマは配布版の manifest が正本。手入力で持たない。
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifestV1, settingValueProblem, SETTINGS_SCHEMA_VERSION, type CatalogPlugin, type PluginManifestV1, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { VersionCache, fileReadConfig, hostTarget, selectNewerStable, type Http, type ReadConfigProvider } from "@agent-hand/bantou-agent-bridge/distribution";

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
  /** 採用した版の manifest（モデル・設定スキーマの正本）。取れなければ null。 */
  manifestOf(plugin: { pluginId: string; pluginVersion: string }): PluginManifestV1 | null;
  /** この host の対象 ID。 */
  target: string;
  /** 採用済みの項目の配布元から、より新しい安定版を検知して検証する（採用はしない）。 */
  discover(plugin: CatalogPlugin): Promise<DiscoverOutcome>;
}

export type DiscoverOutcome =
  | { status: "up-to-date" }
  | { status: "found"; plugin: CatalogPlugin; manifest: PluginManifestV1 }
  /** 一覧が取れない・全候補が検証に落ちた・設定スキーマの版が未対応。現行を維持する。 */
  | { status: "keep-current"; reason: string };

/** 版を替える時の実行設定: 新しい版の設定スキーマで正しい今の値は保ち、新しいキーは既定値、消えたキーは落とす。 */
export function carrySettings(old: Record<string, unknown>, schema: PluginManifestV1["settings"]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const f of schema.fields) {
    const v = old[f.key];
    out[f.key] = v !== undefined && settingValueProblem(f, v) === null ? (v as string | number | boolean) : f.default;
  }
  return out;
}

export interface CenterDistributionOptions {
  /** 版別キャッシュの root（Center の state dir の下）。 */
  cacheRoot: string;
  /** 候補の検証の一時 dir の親（Center の置き場の中。共有の /tmp を使わない）。 */
  tmpRoot: string;
  /** 資格の取り方。既定は Center の host の読み取り設定（~/.config/bantou/package-read.json）。 */
  credentials?: ReadConfigProvider;
  http?: Http;
  /** test 用。既定は hostTarget()。 */
  target?: string;
  log?: (m: string) => void;
}

const MANIFEST_FILE = "bantou-plugin.json";
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;

export function createCenterPluginDistribution(o: CenterDistributionOptions): CenterPluginDistribution {
  const credentials = o.credentials ?? fileReadConfig();
  const fetch = { credentials, ...(o.http ? { http: o.http } : {}) };
  const target = o.target ?? hostTarget();
  mkdirSync(o.cacheRoot, { recursive: true });
  mkdirSync(o.tmpRoot, { recursive: true });
  const cache = new VersionCache(o.cacheRoot, { fetch });
  const states = new Map<string, PluginPrepState>();
  const manifests = new Map<string, PluginManifestV1>();
  const key = (p: { pluginId: string; pluginVersion: string }): string => `${p.pluginId}@${p.pluginVersion}`;

  const prepare = async (plugin: CatalogPlugin): Promise<void> => {
    const version = plugin.pluginVersion;
    // この host の対象が無い版（Server だけが動かす対象の版）は準備しない。理由を状態に出す。
    if (!plugin.artifacts.some((a) => a.target === target)) {
      const error = `この host の対象（${target}）が無い版（対象: ${[...new Set(plugin.artifacts.map((a) => a.target))].join(", ")}）`;
      states.set(plugin.pluginId, { state: "failed", version, error });
      throw new Error(error);
    }
    states.set(plugin.pluginId, { state: "preparing", version, error: null });
    const r = await cache.prepare(plugin, target);
    if (r.status === "ready") { states.set(plugin.pluginId, { state: "ready", version, error: null }); return; }
    const error = `${r.code}: ${r.reason}`;
    states.set(plugin.pluginId, { state: "failed", version, error });
    o.log?.(`${plugin.pluginId}@${version} を準備できない: ${error}`);
    throw new Error(error);
  };

  const modesOf = (m: PluginManifestV1): ("interactive" | "worker")[] =>
    ([m.capabilities.interactive ? "interactive" : null, m.capabilities.worker ? "worker" : null].filter(Boolean)) as ("interactive" | "worker")[];

  return {
    target,
    prepare,
    async discover(cur) {
      const r = await selectNewerStable(cur.source, cur.pluginVersion, { credentials, ...(o.http ? { http: o.http } : {}), tmpRoot: o.tmpRoot, pluginId: cur.pluginId });
      if (r.status === "up-to-date") return { status: "up-to-date" };
      if (r.status === "keep-current") return { status: "keep-current", reason: r.rejected.map((x) => `${x.version}: ${x.code}: ${x.reason}`).join("; ") || "採用できる版が無い" };
      const d = r.draft;
      const m = d.manifest;
      if (m.settings.schemaVersion !== SETTINGS_SCHEMA_VERSION) return { status: "keep-current", reason: `${d.pluginVersion}: 設定スキーマの版 ${String(m.settings.schemaVersion)} は未対応` };
      const keep = cur.execution.modes.filter((x) => modesOf(m).includes(x));
      const plugin: CatalogPlugin = {
        pluginId: d.pluginId, enabled: cur.enabled, source: cur.source, pluginVersion: d.pluginVersion, contractVersion: d.contractVersion,
        artifacts: d.artifacts,
        execution: { ...cur.execution, modes: keep.length ? keep : modesOf(m).length ? modesOf(m) : ["worker"], settingsSchemaVersion: m.settings.schemaVersion, settings: carrySettings(cur.execution.settings as Record<string, unknown>, m.settings) },
      };
      manifests.set(key(d), m);
      return { status: "found", plugin, manifest: m };
    },
    ensure(plugin) { void prepare(plugin).catch(() => {}); },
    status(p) { const s = states.get(p.pluginId); return s && s.version === p.pluginVersion ? { ...s } : undefined; },
    manifestOf(p) {
      const k = key(p);
      const m = manifests.get(k);
      if (m) return m;
      const dir = cache.resolve(p.pluginId, p.pluginVersion, target);
      if (!dir) return null;
      try {
        const v = validateManifestV1(JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8")));
        if (!v.ok) return null;
        manifests.set(k, v.value);
        return v.value;
      } catch { return null; }
    },
    async adopt({ pluginId, source }) {
      // 今の採用版は無いので、0.0.0 より新しい最新の互換の安定版を選ぶ。manifest・契約・対象・entrypoint・integrity はここで検証される。
      const r = await selectNewerStable(source, "0.0.0", { credentials, ...(o.http ? { http: o.http } : {}), tmpRoot: o.tmpRoot, pluginId });
      if (r.status !== "found") {
        const why = r.status === "up-to-date" ? "採用できる安定版が無い" : r.rejected.map((x) => `${x.version}: ${x.code}: ${x.reason}`).join("; ") || "採用できる版が無い";
        throw new Error(`${pluginId} を採用できない（${why}）`);
      }
      const d = r.draft;
      manifests.set(key(d), d.manifest);
      const m = d.manifest;
      const modes = modesOf(m);
      const settings = Object.fromEntries(m.settings.fields.map((f) => [f.key, f.default]));
      return {
        pluginId: d.pluginId, enabled: true, source, pluginVersion: d.pluginVersion, contractVersion: d.contractVersion,
        artifacts: d.artifacts,
        execution: { modes: modes.length ? modes : ["worker"], startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS, settingsSchemaVersion: m.settings.schemaVersion, settings },
      };
    },
  };
}
