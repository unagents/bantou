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
  /** 別の URL から登録済みでも、外して入れ替えてよいエージェント名。省くと入れ替えない。 */
  replace?: readonly string[];
}

const kurocoCode = (e: unknown): string | undefined => { const c = (e as { code?: unknown } | null)?.code; return typeof c === "string" ? c : undefined; };

/**
 * 配布アーカイブを取得・検証して配置し、中のエージェントを台帳へ登録する（取得の可否は configure した方針が決める）。
 * 版が変わると URL が変わり、SDK は同名を agent_name_taken で断る。その時だけ、replace に在って登録済みの名前を外して入れ直す。
 * 入れ直しが失敗すると、外した名前は台帳に戻らない（エラーに名前を入れる）。
 */
export async function loadKurocoAgents(req: KurocoAgentArchive, sdk: Pick<KurocoSDK, "loadAgent" | "removeAgent" | "listAgents"> = kuroco): Promise<{ replaced: string[] }> {
  try {
    await sdk.loadAgent(req.url, { sha256: req.sha256 });
    return { replaced: [] };
  } catch (e) {
    if (kurocoCode(e) !== "agent_name_taken") throw e;
    const registered = new Set(sdk.listAgents());
    const replaced = [...new Set(req.replace ?? [])].filter((n) => registered.has(n));
    if (replaced.length === 0) throw e;
    for (const n of replaced) await sdk.removeAgent(n);
    try {
      await sdk.loadAgent(req.url, { sha256: req.sha256 });
    } catch (e2) {
      throw new Error(`kuroco sdk: 入れ替えの配置に失敗した（台帳から外した名前: ${replaced.join(", ")}）: ${e2 instanceof Error ? e2.message : String(e2)}`, { cause: e2 });
    }
    return { replaced };
  }
}

export interface KurocoAgentPlacement {
  /** カタログの pluginId。前に配置した名前を覚える単位。 */
  pluginId: string;
  /** 配布アーカイブの URL と SHA-256（KurocoAgentArchive と同じ）。 */
  url: string;
  sha256: string;
}

export interface KurocoAgentPlacer {
  /** 配置する。同じ pluginId・url・sha256 を配置済みなら何もしない（skipped）。agents はこの配置で台帳に増えた名前。 */
  place(req: KurocoAgentPlacement): Promise<{ replaced: string[]; agents: string[]; skipped: boolean }>;
}

/**
 * pluginId ごとに「この process が前に配置した時に台帳へ増えた名前」を覚え、版が変わった時に入れ替えてよい名前として loadKurocoAgents へ渡す。
 * 台帳の中身は読まない（名前は listAgents の前後の差で知る）。配置は 1 件ずつ順に行う（差を混ぜないため）。
 * 覚えはメモリだけ。再起動の後は入れ替えてよい名前が分からないので、版が変わった配置は agent_name_taken のまま失敗する。
 */
export function createKurocoAgentPlacer(sdk: Pick<KurocoSDK, "loadAgent" | "removeAgent" | "listAgents"> = kuroco): KurocoAgentPlacer {
  const placed = new Map<string, { url: string; sha256: string; agents: string[] }>();
  let tail: Promise<unknown> = Promise.resolve();
  const run = async (req: KurocoAgentPlacement): Promise<{ replaced: string[]; agents: string[]; skipped: boolean }> => {
    const prev = placed.get(req.pluginId);
    if (prev && prev.url === req.url && prev.sha256 === req.sha256) return { replaced: [], agents: [...prev.agents], skipped: true };
    const before = sdk.listAgents();
    try {
      const { replaced } = await loadKurocoAgents({ url: req.url, sha256: req.sha256, replace: prev?.agents ?? [] }, sdk);
      const kept = new Set(before.filter((n) => !replaced.includes(n)));
      const agents = sdk.listAgents().filter((n) => !kept.has(n));
      placed.set(req.pluginId, { url: req.url, sha256: req.sha256, agents });
      return { replaced, agents, skipped: false };
    } catch (e) {
      // 入れ替えの途中で失敗すると、外した名前は台帳に無い。覚えは台帳に残っている名前だけにする。
      if (prev) {
        const now = new Set(sdk.listAgents());
        const left = prev.agents.filter((n) => now.has(n));
        if (left.length > 0) placed.set(req.pluginId, { ...prev, agents: left }); else placed.delete(req.pluginId);
      }
      throw e;
    }
  };
  return { place(req) { const p = tail.then(() => run(req)); tail = p.catch(() => {}); return p; } };
}
