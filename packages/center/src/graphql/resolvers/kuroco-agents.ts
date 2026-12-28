import { GraphQLError } from "graphql";
import { KurocoAgentAuthError, type KurocoAgentRecord } from "../../kuroco-agents.js";
import type { GraphqlContext } from "../context.js";

/**
 * 保存した Kuroco の agent の resolver（schema-kuroco-agents.ts。#238）。
 * 認証の関門は store（kuroco-agents.ts）の中に在る。ここは入力の形を確かめて呼び、断りを GraphQL の失敗にするだけ。
 */
type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

const TEXT_MAX = 200;
const text = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > TEXT_MAX) throw new GraphQLError(`${name} は 1〜${TEXT_MAX} 文字`, { extensions: { code: "BAD_USER_INPUT" } });
  return v;
};
const storeOf = (ctx: GraphqlContext) => {
  const s = ctx.services.kurocoAgents;
  if (!s) throw new GraphQLError("Kuroco の agent の保存を扱えない center", { extensions: { code: "OPERATION_FAILED" } });
  return s;
};
/** store の断りを GraphQL の失敗にする（yoga は素の Error を mask するので GraphQLError にする）。認証が理由の時は状態を付ける。 */
const failed = (e: unknown): GraphQLError =>
  e instanceof GraphQLError ? e
  : new GraphQLError(e instanceof Error ? e.message : String(e), { extensions: { code: "OPERATION_FAILED", ...(e instanceof KurocoAgentAuthError ? { reason: e.code, authState: e.state } : {}) } });
const view = (a: KurocoAgentRecord) => ({ id: a.id, name: a.name, agentName: a.agentName, modelKey: a.modelKey ?? null, createdAt: a.createdAt });

export const kurocoAgentsResolvers: { Query: Record<string, Resolver>; Mutation: Record<string, Resolver> } = {
  Query: {
    kurocoAgents: async (_p, _a, ctx) => {
      try { return (await storeOf(ctx).list()).map(view); } catch (e) { throw failed(e); }
    },
  },
  Mutation: {
    createKurocoAgent: async (_p, args, ctx) => {
      const name = text(args.name, "name");
      const agentName = text(args.agentName, "agentName");
      const modelKey = args.modelKey == null ? null : text(args.modelKey, "modelKey");
      try { return view(await storeOf(ctx).create({ name, agentName, modelKey })); } catch (e) { throw failed(e); }
    },
    removeKurocoAgent: async (_p, args, ctx) => {
      const id = text(args.id, "id");
      try { return await storeOf(ctx).remove(id); } catch (e) { throw failed(e); }
    },
  },
};
