// Kuroco の利用側の入口（SDK。@kuroco/runtime の kuroco）を呼ぶ結線（#82）。
// 設定の値を作るのは sdk.ts。ここは SDK を呼ぶだけで、状態を持たない（セッションごとの設定は呼ぶ側が持つ）。
// モデル・許可の方式を後から変える口は作らない。query を作るたびに、その時点の options で createKurocoModel を呼ぶ。
import type { Model, Options } from "@kuroco/contract";
import { kuroco, type KurocoSDK } from "@kuroco/runtime";
import { buildKurocoSdkConfig, type KurocoSdkPolicy } from "./sdk.ts";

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
}

/** 配置済みのエージェントから、options を束縛した Model を 1 つ作る。実行は返した Model の query で始まる。 */
export async function createKurocoModel(req: KurocoModelRequest, sdk: Pick<KurocoSDK, "agents" | "createAgent"> = kuroco): Promise<Model> {
  const agents = sdk.agents;
  const info = Object.hasOwn(agents, req.agent) ? agents[req.agent] : undefined;
  if (!info) throw new Error(`kuroco sdk: 配置されていないエージェント: ${req.agent}`);
  const key = req.modelKey ?? info.defaultModel;
  if (!info.models.some((m) => m.key === key)) throw new Error(`kuroco sdk: エージェント ${req.agent} に無いモデル: ${key}`);
  const exports = await sdk.createAgent(req.agent, req.options);
  const make = Object.hasOwn(exports, key) ? exports[key] : undefined;
  if (typeof make !== "function") throw new Error(`kuroco sdk: エージェント ${req.agent} がモデル ${key} を export していない`);
  return make();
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
  /** 配布アーカイブの URL と SHA-256（KurocoAgentArchive と同じ）。 */
  url: string;
  sha256: string;
}

export interface KurocoAgentPlacer {
  /** 配置する。同じ pluginId・url・sha256 をこの process が配置済みなら何もしない（skipped）。agents はこの配置で台帳に増えた名前。 */
  place(req: KurocoAgentPlacement): Promise<{ agents: string[]; skipped: boolean }>;
}

/**
 * 配置を 1 件ずつ順に行い、同じ成果物の配置を繰り返さない。台帳の中身は読まない（増えた名前は listAgents の前後の差で、log 用）。
 * 版の入れ替えはしない。別の URL から同名が登録済みなら agent_name_taken のまま失敗し、前の版が残る。
 */
export function createKurocoAgentPlacer(sdk: Pick<KurocoSDK, "loadAgent" | "listAgents"> = kuroco): KurocoAgentPlacer {
  const placed = new Map<string, { url: string; sha256: string; agents: string[] }>();
  let tail: Promise<unknown> = Promise.resolve();
  const run = async (req: KurocoAgentPlacement): Promise<{ agents: string[]; skipped: boolean }> => {
    const prev = placed.get(req.pluginId);
    if (prev && prev.url === req.url && prev.sha256 === req.sha256) return { agents: [...prev.agents], skipped: true };
    const before = new Set(sdk.listAgents());
    await loadKurocoAgents({ url: req.url, sha256: req.sha256 }, sdk);
    const agents = sdk.listAgents().filter((n) => !before.has(n));
    placed.set(req.pluginId, { url: req.url, sha256: req.sha256, agents });
    return { agents, skipped: false };
  };
  return { place(req) { const p = tail.then(() => run(req)); tail = p.catch(() => {}); return p; } };
}

export interface KurocoReadyArtifact {
  pluginId: string;
  pluginVersion: string;
  /** 版一覧の URL。相対の archive はこれを基準に解く（SDK の版一覧の解き方と同じ）。 */
  sourceUrl: string;
  /** 版一覧の archive の文字列（相対か絶対）。 */
  archive: string;
  sha256: string;
}

/**
 * 準備が ready になった成果物を配置する（URL の組み立て → 配置 → 記録）。Center と Server の daemon が同じ形で呼ぶ。
 * 投げない。失敗は log へ書くだけ（配置の失敗で準備の状態を変えない）。
 */
export async function placeReadyKurocoArtifact(r: KurocoReadyArtifact, place: KurocoAgentPlacer["place"], log: (m: string) => void): Promise<void> {
  const what = `${r.pluginId}@${r.pluginVersion}`;
  let url: string;
  try { url = new URL(r.archive, r.sourceUrl).href; } catch { log(`${what} を SDK へ配置できない: アーカイブの URL を作れない`); return; }
  try {
    const p = await place({ pluginId: r.pluginId, url, sha256: r.sha256 });
    if (!p.skipped) log(`${what} を SDK へ配置した（増えたエージェント: ${p.agents.join(", ") || "なし"}）`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (kurocoCode(e) === "agent_name_taken") log(`${what} を SDK へ配置できない: 同名のエージェントが別の URL（前の版）から登録済み。SDK に版を入れ替える口が無いので、前の版の登録のまま残す（${m}）`);
    else log(`${what} を SDK へ配置できない: ${m}`);
  }
}
