// Center 自身の配置の準備（external-plugin-catalog §2.1・§3・#83）。
// - 準備: 採用済みのカタログ項目の、この host に合う成果物を、公式 SDK の loadAgent（sha256 つき）で配置し、agents から登録名と models を読む。
// - 取得・展開・manifest の解析は Kuroco が行う。ここは配置を頼み、照会の結果を受けるだけ。
// - 採用（版の選択）と新しい版の検知は、公式 SDK に版の一覧と版指定の準備が無いので未対応（#91）。版・設定・modes は作らない。
import { targetKey, type CatalogArtifact, type CatalogPlugin, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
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
  /** 配置した版の agent（登録名と models）。配置できていなければ null。 */
  infoOf(plugin: { pluginId: string; pluginVersion: string }): PreparedAgent | null;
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
  /** test 用。既定は kurocoHostTarget()。 */
  target?: KurocoTarget;
  log?: (m: string) => void;
}

const UNSUPPORTED = "公式 SDK に版の一覧と版指定の準備が無い（未対応: #91）";

/** 成果物の URL。artifactId が https の絶対 URL ならそのまま、相対なら配布元の URL を基準に解決する。 */
export function artifactUrl(source: PluginSource, artifactId: string): string {
  return artifactId.startsWith("https://") ? artifactId : new URL(artifactId, source.url).href;
}

export function createCenterPluginDistribution(o: CenterDistributionOptions): CenterPluginDistribution {
  const kuroco = o.kuroco;
  const target = o.target ?? kurocoHostTarget();
  const states = new Map<string, PluginPrepState>();
  const infos = new Map<string, PreparedAgent>();
  const key = (p: { pluginId: string; pluginVersion: string }): string => `${p.pluginId}@${p.pluginVersion}`;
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
    states.set(plugin.pluginId, { state: "preparing", version, error: null });
    let found: PreparedAgent;
    try {
      const before = new Set(Object.keys(kuroco.agents));
      await kuroco.loadAgent(artifactUrl(plugin.source, art.artifactId), { sha256: art.sha256 });
      // 登録名は配布物が決める（pluginId と同じとは限らない）。pluginId と同じ名前があればそれ、無ければ今回増えた名前がちょうど 1 件の時だけ採る。
      const after = kuroco.agents;
      const added = Object.keys(after).filter((n) => !before.has(n));
      const name = Object.hasOwn(after, plugin.pluginId) ? plugin.pluginId : added.length === 1 ? added[0]! : null;
      if (name === null) throw new Error(`登録名を特定できない（pluginId と同じ名前が無い。今回増えた名前: ${added.length ? added.join(", ") : "無し"}）`);
      const a = after[name]!;
      if (a.models.length === 0) throw new Error("models が 0 件");
      if (!a.models.some((m) => m.key === a.defaultModel)) throw new Error(`defaultModel ${a.defaultModel} が models に無い`);
      found = { agentName: name, models: a.models, defaultModel: a.defaultModel };
    } catch (e) {
      return fail(msg(e));
    }
    infos.set(key(plugin), found);
    states.set(plugin.pluginId, { state: "ready", version, error: null });
  };

  return {
    target,
    prepare,
    ensure(plugin) { void prepare(plugin).catch(() => {}); },
    status(p) { const s = states.get(p.pluginId); return s && s.version === p.pluginVersion ? { ...s } : undefined; },
    infoOf(p) { return infos.get(key(p)) ?? null; },
    async discover() { return { status: "keep-current", reason: `新しい版を検知できない（${UNSUPPORTED}）` }; },
    async adopt({ pluginId }) { throw new Error(`${pluginId} を採用できない（${UNSUPPORTED}）`); },
  };
}
