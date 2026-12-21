import { GraphQLError } from "graphql";
import { RequestError } from "../../request-openspec.js";
import { SESSION_NAME } from "../../sessions.js";
import type { GraphqlContext } from "../context.js";

/**
 * 依頼の詳細・成果物・削除の resolver（schema-request.ts）。sessionChanges と同じく、鍵の種類で分けない。
 * 失敗は GraphQLError の extensions に code・reason・missing を載せて返す（yoga は素の Error を mask するので GraphQLError にする）。
 */
type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

/** session 名の検査（sessionChanges と同じ）。 */
function checkSessionName(name: string): string {
  if (!SESSION_NAME.test(name)) throw new GraphQLError("session の名前は英数字と _ - のみ");
  return name;
}

/** center の失敗を GraphQL の失敗にする。 */
export function requestFailure(e: unknown): never {
  if (e instanceof GraphQLError) throw e;
  if (e instanceof RequestError) {
    throw new GraphQLError(e.message, {
      extensions: { code: e.code, ...(e.reason ? { reason: e.reason } : {}), ...(e.missing ? { missing: e.missing } : {}) },
    });
  }
  throw new GraphQLError(e instanceof Error ? e.message : String(e));
}

const iso = (ms: number | null): string | null => (ms === null || !Number.isFinite(ms) ? null : new Date(ms).toISOString());

export const requestQueryResolvers: Record<string, Resolver> = {
  sessionRequest: async (_p, args, { services }) => {
    try {
      const detail = await services.readSessionRequest(checkSessionName(String(args.session)), String(args.id));
      return { ...detail, updatedAt: iso(detail.updatedAt) };
    } catch (e) {
      return requestFailure(e);
    }
  },

  sessionRequestArtifact: async (_p, args, { services }) => {
    try {
      const capability = typeof args.capability === "string" ? args.capability : undefined;
      return await services.readSessionRequestArtifact(checkSessionName(String(args.session)), String(args.id), String(args.name), capability);
    } catch (e) {
      return requestFailure(e);
    }
  },
};

export const requestMutationResolvers: Record<string, Resolver> = {
  deleteSessionRequest: async (_p, args, { services }) => {
    try {
      // 削除は取り返しがつかないので、center に実在する session の名前の時だけ通す（名前の形が合うだけの store には届かせない）
      const session = checkSessionName(String(args.session));
      await services.sessions.whenLoaded?.();
      if (!services.sessions.list().some((s) => s.name === session)) {
        throw new GraphQLError("未定義の session", { extensions: { code: "NOT_FOUND" } });
      }
      return await services.deleteSessionRequest(session, String(args.id));
    } catch (e) {
      return requestFailure(e);
    }
  },
};

/** schema に渡す resolver（resolvers/index.ts の物とは別の塊。schema.ts が並べて渡す）。 */
export const requestResolvers = { Query: requestQueryResolvers, Mutation: requestMutationResolvers };
