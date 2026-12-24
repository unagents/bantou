// Kuroco の利用側の入口（SDK。@kuroco/runtime の kuroco）を呼ぶ結線（#82）。
// 設定の値を作るのは sdk.ts。ここは SDK を呼ぶだけで、状態を持たない（セッションごとの設定は呼ぶ側が持つ）。
// モデル・許可の方式を後から変える口は作らない。query を作るたびに、その時点の options で createKurocoModel を呼ぶ。
import type { Model, Options } from "@kuroco/contract";
import { kuroco, type KurocoSDK } from "@kuroco/runtime";
import { buildKurocoSdkConfig, kurocoReleasePins, type KurocoReleasePins, type KurocoSdkPolicy } from "./sdk.ts";

/** Bantou のホストの方針を SDK へ設定する。方針の誤りは configure を呼ぶ前に投げる。通信も配置先の作成もしない。 */
export function configureKurocoSdk(policy: KurocoSdkPolicy, sdk: Pick<KurocoSDK, "configure"> = kuroco): void {
  sdk.configure(buildKurocoSdkConfig(policy));
}

export interface KurocoModelRequest {
  /** 配置済みのエージェント名（kuroco.listAgents() に在る名前）。 */
  agent: string;
  /** モデルの key。省くと manifest の defaultModel。一覧に無い key は断る（別のモデルへ黙って替えない）。 */
  modelKey?: string;
  /** この query の時点の設定。SDK が検査・複製するので、後から書き換えても効かない。 */
  options: Options;
  /** plugin が未対応と明示した option を外して作り直した時に呼ぶ（今は env だけ）。記録用。 */
  onDroppedOption?: (key: "env") => void;
}

/** 配置済みのエージェントから、options を束縛した Model を 1 つ作る。実行は返した Model の query で始まる。 */
export async function createKurocoModel(req: KurocoModelRequest, sdk: Pick<KurocoSDK, "agents" | "createAgent"> = kuroco): Promise<Model> {
  const agents = sdk.agents;
  const info = Object.hasOwn(agents, req.agent) ? agents[req.agent] : undefined;
  if (!info) throw new Error(`kuroco sdk: 配置されていないエージェント: ${req.agent}`);
  const key = req.modelKey ?? info.defaultModel;
  if (!info.models.some((m) => m.key === key)) throw new Error(`kuroco sdk: エージェント ${req.agent} に無いモデル: ${key}`);
  const build = async (options: Options): Promise<Model> => {
    const exports = await sdk.createAgent(req.agent, options);
    const make = Object.hasOwn(exports, key) ? exports[key] : undefined;
    if (typeof make !== "function") throw new Error(`kuroco sdk: エージェント ${req.agent} がモデル ${key} を export していない`);
    return make();
  };
  try {
    return await build(req.options);
  } catch (e) {
    // rc.2 の契約: env は正式な Options だが、未対応の plugin は失敗で明示する（例: JAI の pack）。
    // 空の env は外しても何も失わないので、その時だけ env を外して 1 回だけ作り直す。
    // 値の入った env は黙って落とさない（認証などを失ったまま実行しない）。エージェント・モデル・option を添えて断る。
    const msg = e instanceof Error ? e.message : String(e);
    const env = req.options.env;
    if (env === undefined || !/Unsupported option: env(?![A-Za-z0-9_])/.test(msg)) throw e;
    const count = Object.keys(env).length;
    if (count > 0) {
      throw Object.assign(new Error(`kuroco sdk: エージェント ${req.agent}（モデル ${key}）は env を受けない。env（${count} 件）を外しては実行しない: ${msg}`), { code: "kuroco_env_unsupported", agent: req.agent, modelKey: key, option: "env", cause: e });
    }
    const rest = Object.fromEntries(Object.entries(req.options).filter(([k]) => k !== "env")) as Options;
    req.onDroppedOption?.("env");
    return build(rest);
  }
}

export interface KurocoAgentArchive {
  /** 配布アーカイブの https の URL（.tar.gz／.tgz。query・fragment なし）。台帳の source になる。 */
  url: string;
  /** アーカイブの SHA-256（小文字 16 進 64 桁）。 */
  sha256: string;
}

const kurocoCode = (e: unknown): string | undefined => { const c = (e as { code?: unknown } | null)?.code; return typeof c === "string" ? c : undefined; };

/**
 * 配布アーカイブを取得・検証して配置し、中のエージェントを台帳へ登録する（取得の可否は configure した方針が決める）。
 * 版が変わると URL（台帳の source）が変わり、SDK は同名を agent_name_taken で断る。その時 SDK は台帳を書かないので、前の版の登録が残る。
 * ここでは外して入れ直さない（removeAgent → loadAgent は 2 回の書き込みで、入れ直しが失敗すると前の版を失う）。
 */
export async function loadKurocoAgents(req: KurocoAgentArchive, sdk: Pick<KurocoSDK, "loadAgent"> = kuroco): Promise<void> {
  await sdk.loadAgent(req.url, { sha256: req.sha256 });
}

export interface KurocoAgentPlacement {
  /** カタログの pluginId。配置済みかを覚える単位。 */
  pluginId: string;
  /** 台帳の source。版が変わっても同じ値（カタログの source.url＝版一覧の URL。query・fragment なしの https）。 */
  source: string;
  /** 今回の採用版のリリース記述（assets[] を持つ JSON）の URL。この配置で SDK が読むのはこれだけ。 */
  releaseUrl: string;
  /** リリース記述の assets[] から選ぶアセットの名前（カタログの artifactId の file 名）。 */
  asset: string;
  /** アーカイブの SHA-256（カタログの値）。リリース記述の digest と違えば SDK が digest_mismatch で断る。 */
  sha256: string;
}

export interface KurocoAgentPlacer {
  /** 配置する。同じ pluginId・source・releaseUrl・asset・sha256 をこの process が配置済みなら何もしない（skipped）。agents はこの配置で台帳に増えた名前。 */
  place(req: KurocoAgentPlacement): Promise<{ agents: string[]; skipped: boolean }>;
}

/**
 * 配置を 1 件ずつ順に行い、同じ成果物の配置を繰り返さない。台帳の中身は読まない（増えた名前は listAgents の前後の差で、log 用）。
 * 版の更新は、同じ source への loadAgent 1 回（SDK の台帳の書き換え 1 回）。失敗した時 SDK は台帳を書かないので、前の版が残る。
 * pin と loadAgent は順番待ちの中で続けて行う（別の配置の pin が間に入らない）。
 */
export function createKurocoAgentPlacer(sdk: Pick<KurocoSDK, "loadAgent" | "listAgents"> = kuroco, pins: KurocoReleasePins = kurocoReleasePins): KurocoAgentPlacer {
  const placed = new Map<string, { key: string; agents: string[] }>();
  let tail: Promise<unknown> = Promise.resolve();
  const run = async (req: KurocoAgentPlacement): Promise<{ agents: string[]; skipped: boolean }> => {
    const key = JSON.stringify([req.source, req.releaseUrl, req.asset, req.sha256]);
    const prev = placed.get(req.pluginId);
    if (prev && prev.key === key) return { agents: [...prev.agents], skipped: true };
    const before = new Set(sdk.listAgents());
    pins.pin(req.source, req.releaseUrl);
    await sdk.loadAgent(req.source, { sha256: req.sha256, asset: req.asset });
    const agents = sdk.listAgents().filter((n) => !before.has(n));
    placed.set(req.pluginId, { key, agents });
    return { agents, skipped: false };
  };
  return { place(req) { const p = tail.then(() => run(req)); tail = p.catch(() => {}); return p; } };
}

export interface KurocoReadyArtifact {
  pluginId: string;
  pluginVersion: string;
  /** 版一覧の URL。台帳の source になり、リリース記述の URL の基準にもなる。 */
  sourceUrl: string;
  /** 版一覧の archive の文字列（相対か絶対）。file 名をアセットの名前に使う。 */
  archive: string;
  sha256: string;
}

/** 採用版のリリース記述の置き場（版一覧の URL 基準）。配布元は版ごとにこの file を置く。 */
export function kurocoReleaseUrl(sourceUrl: string, pluginVersion: string): string {
  return new URL(`releases/${encodeURIComponent(pluginVersion)}.json`, sourceUrl).href;
}

/**
 * 準備が ready になった成果物を配置する（source・リリース記述・アセット名の組み立て → 配置 → 記録）。Center と Server の daemon が同じ形で呼ぶ。
 * 投げない。失敗は log へ書くだけ（配置の失敗で準備の状態を変えない）。
 */
export async function placeReadyKurocoArtifact(r: KurocoReadyArtifact, place: KurocoAgentPlacer["place"], log: (m: string) => void): Promise<void> {
  const what = `${r.pluginId}@${r.pluginVersion}`;
  let source: string;
  let releaseUrl: string;
  let asset: string;
  try {
    source = new URL(r.sourceUrl).href;
    releaseUrl = kurocoReleaseUrl(source, r.pluginVersion);
    asset = decodeURIComponent(new URL(r.archive, source).pathname.split("/").pop() ?? "");
    if (asset === "") throw new Error("アセットの名前が空");
  } catch { log(`${what} を SDK へ配置できない: source・リリース記述・アセット名を作れない`); return; }
  try {
    const p = await place({ pluginId: r.pluginId, source, releaseUrl, asset, sha256: r.sha256 });
    if (!p.skipped) log(`${what} を SDK へ配置した（増えたエージェント: ${p.agents.join(", ") || "なし"}）`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (kurocoCode(e) === "agent_name_taken") log(`${what} を SDK へ配置できない: 同名のエージェントが別の配布元（別の source）から登録済み。前の登録のまま残す（${m}）`);
    else log(`${what} を SDK へ配置できない: ${m}（前の版の登録は残る）`);
  }
}
