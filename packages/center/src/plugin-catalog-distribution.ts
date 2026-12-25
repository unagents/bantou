// Center の版の採用と、Center 自身の版別キャッシュの準備（external-plugin-catalog §2.1・§3）。
// - 採用: 追加された配布元から最新互換の安定版を選び、検証できた版だけをカタログ項目にする。取れない・検証に落ちたら失敗（現行を維持）。
// - 準備: 採用した項目の、この host の対象の版を KurocoPort.preparePlugin で非同期に用意し、状態を出す。
// - 取得・展開・manifest の解析は Kuroco（KurocoPort）が行う。ここは info を受けて版を選び、カタログ項目にするだけ。
import { SETTINGS_SCHEMA_VERSION, SUPPORTED_CONTRACT_VERSION, isCompatibleContract, targetKey, MAX_ARTIFACTS, ARCHS, PLATFORMS, artifactIdProblem, type CatalogArtifact, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { bantouModesOf, contractVersionString, kurocoHostTarget, sameTarget, settingDefProblem, settingValueProblem, targetMatches, toKurocoSource, type AvailableVersion, type KurocoPort, type KurocoTarget, type PluginInfo, type PreparedInfo } from "./kuroco-port.ts";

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
  /** 採用した版の info（Kuroco の preparePlugin が返した PreparedInfo.plugins の 1 件。Kuroco の PluginInfo の形のまま。ref は持たない）。取れなければ null。 */
  infoOf(plugin: { pluginId: string; pluginVersion: string }): PluginInfo | null;
  /** この host の Kuroco 対象（runtime は 'bun'）。 */
  target: KurocoTarget;
  /** 採用済みの項目の配布元から、より新しい安定版を検知して検証する（採用はしない）。 */
  discover(plugin: CatalogPlugin): Promise<DiscoverOutcome>;
}

export type DiscoverOutcome =
  | { status: "up-to-date" }
  | { status: "found"; plugin: CatalogPlugin; info: PluginInfo }
  /** 一覧が取れない・全候補が検証に落ちた・設定スキーマの版が未対応。現行を維持する。 */
  | { status: "keep-current"; reason: string };

/** 版を替える時の実行設定: 新しい版の設定で正しい今の値は保ち、新しいキーは既定値（既定が無ければ欠けたまま）、消えたキーは落とす。 */
export function carrySettings(old: Record<string, unknown>, schema: PluginInfo["settings"]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, d] of Object.entries(schema)) {
    const v = old[k];
    if (v !== undefined && settingValueProblem(d, v) === null) out[k] = v as string | number | boolean;
    else if (d.default !== undefined) out[k] = d.default;
  }
  return out;
}

export interface CenterDistributionOptions {
  /** Kuroco の口（仕様 §2）。 */
  kuroco: KurocoPort;
  /** test 用。既定は kurocoHostTarget()。 */
  target?: KurocoTarget;
  log?: (m: string) => void;
  /** 準備が ready になり、その成果物がこの host の対象に合う時だけ呼ぶ（SDK の台帳への配置に使う。#82）。投げても準備の状態は変えない。 */
  onReady?: (r: CenterPluginReady) => void;
}

export interface CenterPluginReady { plugin: CatalogPlugin; artifact: CatalogArtifact }

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const ARCH_OK = new Set<string>(ARCHS);
/** 対象の語彙の検証（catalog-v1 の validateTarget と同じ規則）。 */
const targetProblem = (t: KurocoTarget): string | null =>
  !(PLATFORMS as readonly string[]).includes(t.os) ? `os ${String(t.os)} は未知` : !ARCH_OK.has(t.cpu) ? `cpu ${String(t.cpu)} は未知`
  : t.libc !== undefined && t.libc !== "glibc" && t.libc !== "musl" ? "libc は glibc か musl" : t.libc !== undefined && t.os !== "linux" ? "libc は os が linux の時だけ"
  : t.runtime !== undefined && t.runtime !== "node" && t.runtime !== "bun" ? "runtime は node か bun" : null;
const parts = (v: string): number[] => STABLE.exec(v)!.slice(1).map(Number);
const newer = (a: string, b: string): number => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i]! - x[i]!; return 0; };

export function createCenterPluginDistribution(o: CenterDistributionOptions): CenterPluginDistribution {
  const kuroco = o.kuroco;
  const target = o.target ?? kurocoHostTarget();
  const states = new Map<string, PluginPrepState>();
  const infos = new Map<string, PluginInfo>();
  const key = (p: { pluginId: string; pluginVersion: string }): string => `${p.pluginId}@${p.pluginVersion}`;
  const msg = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return `${typeof c === "string" ? c + ": " : ""}${e instanceof Error ? e.message : String(e)}`; };

  const prepare = async (plugin: CatalogPlugin): Promise<void> => {
    const version = plugin.pluginVersion;
    // host の対象に合う成果物があればそれ、無ければ最初の対象（Server だけが動かす版でも info は取れる）。
    const sel = selectArtifact(plugin.artifacts);
    if (!sel.ok) { const error = sel.reason; states.set(plugin.pluginId, { state: "failed", version, error }); o.log?.(`${plugin.pluginId}@${version} を準備できない: ${error}`); throw new Error(error); }
    const art = sel.art;
    states.set(plugin.pluginId, { state: "preparing", version, error: null });
    try {
      const r = await kuroco.preparePlugin({ source: toKurocoSource(plugin.source), version, target: art.target, expectedDigest: art.sha256 });
      const info = r.info.plugins.find((x) => x.pluginId === plugin.pluginId);
      const why = !info ? "配布物に pluginId が無い" : preparedProblem(r.info, art.target, version, art.sha256) ?? infoProblem(info, plugin.pluginId, version);
      if (why) throw new Error(`info を採用できない（${why}）`);
      infos.set(key(plugin), info!);
      states.set(plugin.pluginId, { state: "ready", version, error: null });
      // host で動く成果物だけを知らせる（合う物が無くて最初の対象で info を取った時は知らせない）。通知の失敗で準備を失敗にしない。
      if (o.onReady && targetMatches(target, art.target)) { try { o.onReady({ plugin, artifact: art }); } catch (e) { o.log?.(`${plugin.pluginId}@${version} の ready の通知に失敗: ${msg(e)}`); } }
    } catch (e) {
      const error = msg(e);
      states.set(plugin.pluginId, { state: "failed", version, error });
      o.log?.(`${plugin.pluginId}@${version} を準備できない: ${error}`);
      throw new Error(error);
    }
  };

  /** PreparedInfo 全体の検証（版・対象・ダイジェスト）。 */
  const preparedProblem = (i: PreparedInfo, t: KurocoTarget, version: string, digest: string): string | null =>
    i.version !== version ? "版が違う" : !sameTarget(i.target, t) ? "対象が違う" : i.sha256.toLowerCase() !== digest ? "ダイジェストが違う" : null;

  /** info の検証（pick と prepare で共通）。通れば null、落ちれば理由。設定スキーマの版は Kuroco に無い（Bantou は固定）。暗黙の代替はしない。 */
  const infoProblem = (i: PluginInfo, pluginId: string, version: string): string | null => {
    if (i.pluginId !== pluginId) return "pluginId が違う";
    if (i.version !== version) return "版が違う";
    if (!isCompatibleContract(contractVersionString(i.contractVersion), SUPPORTED_CONTRACT_VERSION)) return `契約の版 ${i.contractVersion} は未対応`;
    if (bantouModesOf(i.capabilities).length === 0) return "capabilities.modes に interactive も worker も無い";
    if (!Array.isArray(i.models) || i.models.length === 0) return "models が 0 件";
    const nd = i.models.filter((m) => m.default === true).length;
    if (nd !== 1) return nd === 0 ? "models に default が無い" : `models の default が ${nd} 件（ちょうど 1 件が必要）`;
    for (const [k, d] of Object.entries(i.settings)) { const w = settingDefProblem(k, d); if (w) return w; }
    return null;
  };

  /** host に合う成果物を選ぶ。複数合えば指定の多い方（libc・runtime）。同じ具体さで複数なら選べない。合う物が無ければ最初の対象（Server だけが動かす版でも info は取れる）。 */
  const selectArtifact = (arts: CatalogArtifact[]): { ok: true; art: CatalogArtifact } | { ok: false; reason: string } => {
    const m = arts.filter((a) => targetMatches(target, a.target));
    if (m.length === 0) return { ok: true, art: arts[0]! };
    const spec = (a: CatalogArtifact): number => (a.target.libc ? 1 : 0) + (a.target.runtime ? 1 : 0);
    const top = Math.max(...m.map(spec));
    const best = m.filter((a) => spec(a) === top);
    return best.length === 1 ? { ok: true, art: best[0]! } : { ok: false, reason: `この host に同じ具体さで合う成果物が複数ある（${best.map((a) => targetKey(a.target)).join(", ")}）` };
  };

  /** 版の候補（新しい安定版から）を準備して info を検証し、最初に通った物を返す。通らなければ理由。 */
  async function pick(source: PluginSource, pluginId: string, above: string | null): Promise<{ ok: true; info: PluginInfo; artifacts: CatalogArtifact[] } | { ok: false; upToDate: boolean; reason: string }> {
    let rows: AvailableVersion[];
    try {
      const ins = await kuroco.inspectSource(toKurocoSource(source));
      rows = ins.filter((v) => v.pluginIds.includes(pluginId) && STABLE.test(v.version));
    } catch (e) { return { ok: false, upToDate: false, reason: msg(e) }; }
    const all = [...new Set(rows.map((v) => v.version))].sort(newer);
    const cand = above === null ? all : all.filter((v) => newer(v, above) < 0);
    if (!cand.length) return { ok: false, upToDate: above !== null && all.length > 0, reason: "採用できる安定版が無い" };
    const rejected: string[] = [];
    for (const version of cand) {
      const vr = rows.filter((v) => v.version === version);
      const artifacts: CatalogArtifact[] = [];
      let dup: string | null = null;
      let bad: string | null = null;
      for (const r of vr) {
        const k = targetKey(r.target);
        if (artifacts.some((a) => targetKey(a.target) === k)) dup = k;
        const tp = targetProblem(r.target);
        const ip = artifactIdProblem(r.archive);
        if (tp || ip) bad ??= tp ? `対象 ${k}: ${tp}` : `artifactId（${k}）: ${ip}`;
        artifacts.push({ target: r.target, artifactId: r.archive, sha256: r.sha256.toLowerCase() });
      }
      if (dup) { rejected.push(`${version}: 対象が重複（${dup}）`); continue; }
      if (bad) { rejected.push(`${version}: ${bad}`); continue; }
      if (artifacts.length > MAX_ARTIFACTS) { rejected.push(`${version}: 成果物が ${artifacts.length} 件（${MAX_ARTIFACTS} 件まで）`); continue; }
      artifacts.sort((a, b) => { const x = targetKey(a.target), y = targetKey(b.target); return x < y ? -1 : x > y ? 1 : 0; });
      const sel = selectArtifact(artifacts);
      if (!sel.ok) { rejected.push(`${version}: ${sel.reason}`); continue; }
      const art = sel.art;
      try {
        const r = await kuroco.preparePlugin({ source: toKurocoSource(source), version, target: art.target, expectedDigest: art.sha256 });
        const i = r.info.plugins.find((x) => x.pluginId === pluginId);
        const why = !i ? "配布物に pluginId が無い" : preparedProblem(r.info, art.target, version, art.sha256) ?? infoProblem(i, pluginId, version);
        if (why) { rejected.push(`${version}: ${why}`); continue; }
        infos.set(key({ pluginId, pluginVersion: version }), i!);
        return { ok: true, info: i!, artifacts };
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
      const keep = cur.execution.modes.filter((x) => bantouModesOf(m.capabilities).includes(x));
      if (keep.length === 0) return { status: "keep-current", reason: `${m.version}: 今の modes（${cur.execution.modes.join(", ")}）がどれも新しい版の capabilities に無いため採用しない` };
      const plugin: CatalogPlugin = {
        pluginId: m.pluginId, enabled: cur.enabled, source: cur.source, pluginVersion: m.version, contractVersion: contractVersionString(m.contractVersion),
        artifacts: r.artifacts,
        execution: { ...cur.execution, modes: keep, settingsSchemaVersion: SETTINGS_SCHEMA_VERSION, settings: carrySettings(cur.execution.settings as Record<string, unknown>, m.settings) },
      };
      return { status: "found", plugin, info: m };
    },
    ensure(plugin) { void prepare(plugin).catch(() => {}); },
    status(p) { const s = states.get(p.pluginId); return s && s.version === p.pluginVersion ? { ...s } : undefined; },
    infoOf(p) { return infos.get(key(p)) ?? null; },
    async adopt({ pluginId, source }) {
      const r = await (kuroco.withSourceAllowed ? kuroco.withSourceAllowed(toKurocoSource(source), () => pick(source, pluginId, null)) : pick(source, pluginId, null));
      if (!r.ok) throw new Error(`${pluginId} を採用できない（${r.reason}）`);
      const m = r.info;
      const modes = bantouModesOf(m.capabilities);
      const settings = carrySettings({}, m.settings);
      return {
        pluginId: m.pluginId, enabled: true, source, pluginVersion: m.version, contractVersion: contractVersionString(m.contractVersion),
        artifacts: r.artifacts,
        execution: { modes, startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS, settingsSchemaVersion: SETTINGS_SCHEMA_VERSION, settings },
      };
    },
  };
}
