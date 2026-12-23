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
