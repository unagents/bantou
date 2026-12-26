// Center 自身の配置の準備（external-plugin-catalog §2.1・§3・#83）。
// - 準備: 採用済みのカタログ項目の、この host に合う成果物を、公式 SDK の loadAgent（sha256 つき）で配置する。
// - loadAgent が成功したら ready（配置・準備済み。実動の確認ではない）。
// - loadAgent は登録名を返さず、agents は登録元を持たないので、配置した配布物と登録名の対応は結べない。名前は推測せず、項目ごとの models（infoOf）は出さない（#91）。
// - 取得・展開・manifest の解析は Kuroco が行う。ここは配置を頼み、照会の結果を受けるだけ。
// - 採用（版の選択）と新しい版の検知は、公式 SDK に版の一覧と版指定の準備が無いので未対応（#91）。版・設定・modes は作らない。
import { isAllowedSourceUrl, targetKey, type CatalogArtifact, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { kurocoHostTarget, settingValueProblem, targetMatches, type KurocoPort, type KurocoTarget, type ModelInfo, type SettingsSchema } from "./kuroco-port.ts";

export type PluginPrepState = { state: "preparing" | "ready" | "failed"; version: string; error: string | null };

/** 配置した agent の照会結果（公式 SDK の agents[agentName] のまま。版・設定・modes は含まない）。 */
export type PreparedAgent = { agentName: string; models: readonly ModelInfo[]; defaultModel: string };

export interface CenterPluginDistribution {
  /** plugin-catalog-admin の adopt に注入する。未対応（#91）: 必ず reject する。 */
  adopt(req: { pluginId: string; source: PluginSource }): Promise<CatalogPlugin>;
  /** 準備して待つ（失敗は reject）。plugin-catalog-bootstrap の prepare に渡せる。 */
  prepare(plugin: CatalogPlugin): Promise<void>;
  /** 準備を非同期に始める（待たない・投げない）。 */
  ensure(plugin: CatalogPlugin): void;
  /** その項目（版が同じ時だけ）の準備の状態。まだ何もしていなければ undefined。 */
  status(plugin: { pluginId: string; pluginVersion: string }): PluginPrepState | undefined;
  /** 項目ごとの agent（登録名と models）。loadAgent が登録名を返さないので配布物と登録名を結べず、今は常に null（#91）。 */
  infoOf(plugin: { pluginId: string; pluginVersion: string }): PreparedAgent | null;
  /** Kuroco に登録済みの全 agent（公式 SDK の agents のまま、名前順）。どのカタログ項目の配布物から来たかは結べない（#91）。 */
  registeredAgents(): PreparedAgent[];
  /** この host の対象（runtime は 'bun'）。 */
  target: KurocoTarget;
  /** 新しい版の検知。未対応（#91）: 必ず keep-current を返す。 */
  discover(plugin: CatalogPlugin): Promise<DiscoverOutcome>;
}

export type DiscoverOutcome =
  | { status: "up-to-date" }
  | { status: "found"; plugin: CatalogPlugin }
  /** 検知できない。現行を維持する。 */
  | { status: "keep-current"; reason: string };

/** 版を替える時の実行設定: 新しい版の設定で正しい今の値は保ち、新しいキーは既定値（既定が無ければ欠けたまま）、消えたキーは落とす。 */
export function carrySettings(old: Record<string, unknown>, schema: SettingsSchema): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, d] of Object.entries(schema)) {
    const v = old[k];
    if (v !== undefined && settingValueProblem(d, v) === null) out[k] = v as string | number | boolean;
    else if (d.default !== undefined) out[k] = d.default;
  }
  return out;
}

export interface CenterDistributionOptions {
  /** Kuroco の口（公式 SDK の loadAgent・agents）。 */
  kuroco: KurocoPort;
  /** 取得を許す配布元の URL の一覧（カタログに登録された全項目の source.url。#84 の Server の準備と同じ範囲）。呼び出しごとに引く。無ければ項目自身の配布元だけ。 */
  allowedSources?: () => readonly string[];
  /** test 用。既定は kurocoHostTarget()。 */
  target?: KurocoTarget;
  log?: (m: string) => void;
}

const UNSUPPORTED = "公式 SDK に版の一覧と版指定の準備が無い（未対応: #91）";
const NOT_ALLOWED = "成果物の URL が許した配布元ではない（https・userinfo なし・カタログに登録された配布元の origin だけ）";

/** 成果物の URL。artifactId が https の絶対 URL ならそのまま、相対なら配布元の URL を基準に解決する。 */
export function artifactUrl(source: PluginSource, artifactId: string): string {
  return artifactId.startsWith("https://") ? artifactId : new URL(artifactId, source.url).href;
}

export function createCenterPluginDistribution(o: CenterDistributionOptions): CenterPluginDistribution {
  const kuroco = o.kuroco;
  const target = o.target ?? kurocoHostTarget();
  const states = new Map<string, PluginPrepState>();
  const msg = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return `${typeof c === "string" ? c + ": " : ""}${e instanceof Error ? e.message : String(e)}`; };

  /** host に合う成果物を選ぶ。複数合えば指定の多い方（libc・runtime）。同じ具体さで複数なら選べない。合う物が無ければ配置しない。 */
  const selectArtifact = (arts: CatalogArtifact[]): { ok: true; art: CatalogArtifact } | { ok: false; reason: string } => {
    const m = arts.filter((a) => targetMatches(target, a.target));
    if (m.length === 0) return { ok: false, reason: `この host（${targetKey(target)}）に合う成果物が無い` };
    const spec = (a: CatalogArtifact): number => (a.target.libc ? 1 : 0) + (a.target.runtime ? 1 : 0);
    const top = Math.max(...m.map(spec));
    const best = m.filter((a) => spec(a) === top);
    return best.length === 1 ? { ok: true, art: best[0]! } : { ok: false, reason: `この host に同じ具体さで合う成果物が複数ある（${best.map((a) => targetKey(a.target)).join(", ")}）` };
  };

  const prepare = async (plugin: CatalogPlugin): Promise<void> => {
    const version = plugin.pluginVersion;
    const fail = (error: string): never => {
      states.set(plugin.pluginId, { state: "failed", version, error });
      o.log?.(`${plugin.pluginId}@${version} を準備できない: ${error}`);
      throw new Error(error);
    };
    const sel = selectArtifact(plugin.artifacts);
    if (!sel.ok) return fail(sel.reason);
    const art = sel.art;
    // 取得の許可: 成果物の URL は、カタログに登録された配布元の origin の https だけ（共通 helper。#84 と同じ範囲）。外れる URL は Kuroco に渡さない。
    let url: string;
    try { url = artifactUrl(plugin.source, art.artifactId); } catch { return fail(NOT_ALLOWED); }
    if (!isAllowedSourceUrl(url, o.allowedSources ? o.allowedSources() : [plugin.source.url])) return fail(NOT_ALLOWED);
    states.set(plugin.pluginId, { state: "preparing", version, error: null });
    try {
      await kuroco.loadAgent(url, { sha256: art.sha256 });
    } catch (e) {
      return fail(msg(e));
    }
    // 配置・準備済み（実動の確認ではない）。loadAgent は登録名を返さないので、登録名は推測せず持たない（#91）。
    states.set(plugin.pluginId, { state: "ready", version, error: null });
  };

  return {
    target,
    prepare,
    ensure(plugin) { void prepare(plugin).catch(() => {}); },
    status(p) { const s = states.get(p.pluginId); return s && s.version === p.pluginVersion ? { ...s } : undefined; },
    infoOf() { return null; },
    registeredAgents() {
      return Object.entries(kuroco.agents)
        .map(([agentName, a]) => ({ agentName, models: a.models, defaultModel: a.defaultModel }))
        .sort((x, y) => (x.agentName < y.agentName ? -1 : x.agentName > y.agentName ? 1 : 0));
    },
    async discover() { return { status: "keep-current", reason: `新しい版を検知できない（${UNSUPPORTED}）` }; },
    async adopt({ pluginId }) { throw new Error(`${pluginId} を採用できない（${UNSUPPORTED}）`); },
  };
}
