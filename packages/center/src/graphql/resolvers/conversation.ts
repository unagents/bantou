import { GraphQLError } from "graphql";
import type { HubDelivery } from "../../conversation/conversation-hub.js";
import type { ClientRef, ConversationPage } from "../../conversation/types.js";
import type { GraphqlContext } from "../context.js";
import { listen } from "./subscription.js";

/** conversationPage の limit の上限（設計 3.2）。越えたら丸める。 */
export const CONVERSATION_PAGE_MAX_LIMIT = 200;
export const CONVERSATION_PAGE_DEFAULT_LIMIT = 40;

type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

const notConversation = (session: string): GraphQLError =>
  new GraphQLError(`会話の表示の session でない（端末の session か、未定義・止まっている）: ${session}`, { extensions: { code: "OPERATION_FAILED", reason: "not_conversation" } });

const badInput = (message: string): GraphQLError => new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });

const conv = (ctx: GraphqlContext, session: string) => ctx.services.sessions.conversationOf?.(session);

/** hub の event を GraphQL の形に（中身は data に JSON のまま） */
export function toGql(item: HubDelivery): { kind: string; seq: number | null; at: number | null; sessionId: string; data: unknown } {
  if (item.kind === "partial") return { kind: item.kind, seq: null, at: null, sessionId: item.sessionId, data: item };
  return { kind: item.kind, seq: item.seq, at: item.at, sessionId: item.sessionId, data: item };
}

const sessionArg = (args: Record<string, unknown>): string => {
  if (typeof args.session !== "string" || args.session === "") throw badInput("session: 空でない文字列");
  return args.session;
};

export const conversationQueryResolvers: Record<string, Resolver> = {
  conversationPage: (_p, args, ctx) => {
    const session = sessionArg(args);
    const raw = typeof args.limit === "number" ? args.limit : CONVERSATION_PAGE_DEFAULT_LIMIT;
    const limit = Math.min(CONVERSATION_PAGE_MAX_LIMIT, Math.max(0, Math.floor(raw)));
    const c = conv(ctx, session);
    if (!c) {
      const empty: ConversationPage = { events: [], oldestSeq: null, headSeq: 0, epoch: "", hasOlder: false, truncatedBefore: false, partial: [] };
      return empty;
    }
    const page = c.hub.page(session, typeof args.before === "number" ? { before: args.before } : { latest: true }, limit);
    return { ...page, events: page.events.map(toGql) };
  },
};

export const conversationMutationResolvers: Record<string, Resolver> = {
  sendMessage: (_p, args, ctx) => {
    const session = sessionArg(args);
    if (typeof args.text !== "string" || args.text.trim() === "") throw badInput("text: 空でない文字列");
    if (Array.isArray(args.attachmentIds) && args.attachmentIds.length > 0) throw badInput("attachmentIds: 添付付きの発言はまだ受けない（空で渡す）");
    const c = conv(ctx, session);
    if (!c) throw notConversation(session);
    const from: ClientRef = ctx.client ? { kind: ctx.client.kind, id: ctx.client.id } : { kind: "unknown" };
    return { result: c.supervisor.send(args.text, from) ? "ok" : "not_running" };
  },
  interrupt: async (_p, args, ctx) => {
    const session = sessionArg(args);
    const c = conv(ctx, session);
    if (!c) throw notConversation(session);
    const r = await c.supervisor.interrupt();
    return r.ok;
  },
};

/**
 * conversation の購読。hub.subscribe は after より後の差分を流してから live に移る。差分を出せない時は最初に resync を 1 つ流す。
 * resync の後も購読は閉じずに続ける（hub の作りと同じ。client は latest の頁を取り直し、この購読の live はそのまま使える）。
 */
export const conversationSubscriptionResolvers = {
  conversation: {
    subscribe: (_p: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => {
      const session = sessionArg(args);
      const c = conv(ctx, session);
      if (!c) throw notConversation(session);
      const after = typeof args.after === "number" ? args.after : 0;
      const epoch = typeof args.epoch === "string" ? args.epoch : c.hub.epoch;
      return listen<HubDelivery>((emit) => c.hub.subscribe(session, after, epoch, emit));
    },
    resolve: (payload: unknown) => toGql(payload as HubDelivery),
  },
};
