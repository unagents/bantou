import { GraphQLError } from "graphql";
import type { HubDelivery } from "../../conversation/conversation-hub.js";
import type { ClientRef, ConversationPage } from "../../conversation/types.js";
import type { GraphqlContext } from "../context.js";
import { listen } from "./subscription.js";
import { mutationResolvers } from "./mutation.js";
import type { AskReply } from "../../conversation/ask-broker.js";
import { isTempKey, mainOf } from "../../temp/types.js";
import { AttachmentInputError, resolveAttachments, type UserAttachment } from "../../conversation/attachment-input.js";

/** conversationPage の limit の上限（設計 3.2）。越えたら丸める。 */
export const CONVERSATION_PAGE_MAX_LIMIT = 200;
export const CONVERSATION_PAGE_DEFAULT_LIMIT = 40;

type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

const notConversation = (session: string): GraphQLError =>
  new GraphQLError(`会話の表示の session でない（端末の session か、未定義・止まっている）: ${session}`, { extensions: { code: "OPERATION_FAILED", reason: "not_conversation" } });

const badInput = (message: string): GraphQLError => new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });

const conv = (ctx: GraphqlContext, session: string) => ctx.services.sessions.conversationOf?.(session);

/** center の起動の途中なら、session の記録を読み終えるまで待つ（「会話の session でない・空の会話」と答えない）。上限を過ぎたら理由つきの error。 */
const loaded = async (ctx: GraphqlContext): Promise<void> => {
  try { await ctx.services.sessions.whenLoaded?.(); } catch (e) { throw new GraphQLError((e as Error).message, { extensions: { code: "OPERATION_FAILED", reason: "loading" } }); }
};

/** hub の event を GraphQL の形に（中身は data に JSON のまま） */
export function toGql(item: HubDelivery): { kind: string; seq: number | null; at: number | null; sessionId: string; data: unknown } {
  if (item.kind === "partial") return { kind: item.kind, seq: null, at: null, sessionId: item.sessionId, data: item };
  return { kind: item.kind, seq: item.seq, at: item.at, sessionId: item.sessionId, data: item };
}

const sessionArg = (args: Record<string, unknown>): string => {
  if (typeof args.session !== "string" || args.session === "") throw badInput("session: 空でない文字列");
  return args.session;
};

const clientOf = (ctx: GraphqlContext): ClientRef => (ctx.client ? { kind: ctx.client.kind, id: ctx.client.id } : { kind: "unknown" });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** AskReplyInput → AskReply（形が合わなければ null） */
export function toAskReply(r: unknown): AskReply | null {
  if (!isRecord(r)) return null;
  if (r.decision === "allow") {
    if (r.updatedInput != null && !isRecord(r.updatedInput)) return null;
    return { decision: "allow", ...(r.remember === true ? { remember: true } : {}), ...(isRecord(r.updatedInput) ? { updatedInput: r.updatedInput } : {}) };
  }
  if (r.decision === "deny") return { decision: "deny", ...(typeof r.message === "string" ? { message: r.message } : {}) };
  if (r.decision === "answer") {
    // 新しい形 = 問いの文 → 選んだ label の配列。古い形（文字 1 つ）も受ける
    if (!isRecord(r.answers)) return null;
    const answers: Record<string, string[]> = {};
    for (const [q, v] of Object.entries(r.answers)) {
      if (typeof v === "string") answers[q] = [v];
      else if (Array.isArray(v) && v.every((x) => typeof x === "string")) answers[q] = [...v];
      else return null;
    }
    return { decision: "answer", answers };
  }
  return null;
}

const controlFailed = (what: string, r: { kind: string; subtype: string; message?: string }): GraphQLError =>
  new GraphQLError(`${what} に失敗: ${r.message ?? r.kind}`, { extensions: { code: "OPERATION_FAILED", reason: r.kind } });

const tempOf = (ctx: GraphqlContext) => ctx.services.sessions.temp;
const tempInfo = (i: { key: string; state: string; claudeSessionId: string }) => ({ key: i.key, state: i.state, claudeSessionId: i.claudeSessionId });

export const conversationQueryResolvers: Record<string, Resolver> = {
  tempChat: (_p, args, ctx) => {
    const i = tempOf(ctx)?.get(sessionArg(args));
    return i ? tempInfo(i) : null;
  },
  pendingAsks: (_p, args, ctx) => {
    const session = sessionArg(args);
    const c = conv(ctx, session);
    if (!c?.askBroker) return [];
    const extra = isTempKey(session) ? (tempOf(ctx)?.pendingSendAsks(session) ?? []).map((a) => ({ askId: a.askId, data: { ...a, kind: undefined, reason: null } })) : [];
    return [...c.askBroker.pending().map((a) => ({ askId: a.askId, data: a })), ...extra];
  },
  conversationPage: async (_p, args, ctx) => {
    const session = sessionArg(args);
    await loaded(ctx);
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
  openTempChat: async (_p, args, ctx) => {
    const session = sessionArg(args);
    const t = tempOf(ctx);
    if (!t) throw new GraphQLError("一時チャットが使えない center", { extensions: { code: "OPERATION_FAILED", reason: "temp_chat_unavailable" } });
    await loaded(ctx);
    const r = await t.open(session);
    // 画面は reason で「もう一度開く」を出すかを決める（packages/ui/composables/tempChat.ts の openRetryable）
    if (!r.ok) throw new GraphQLError(r.reason, { extensions: { code: "OPERATION_FAILED", reason: r.startFailed ? "temp_chat_start_failed" : "temp_chat_refused" } });
    return tempInfo(r.info);
  },
  closeTempChat: async (_p, args, ctx) => {
    const session = sessionArg(args);
    const t = tempOf(ctx);
    if (!t) return false;
    const had = t.get(session) !== undefined;
    await t.close(session);
    return had;
  },
  sendMessage: async (_p, args, ctx) => {
    const session = sessionArg(args);
    const ids = Array.isArray(args.attachmentIds) ? args.attachmentIds : [];
    // 文が空（空白だけ）でも添付が 1 つ以上在れば送れる（画像だけの発言）。どちらも無ければ断る
    if (typeof args.text !== "string" || (args.text.trim() === "" && ids.length === 0)) throw badInput("text: 空でない文字列");
    if (ids.some((x) => typeof x !== "string")) throw badInput("attachmentIds: 文字列の配列");
    if (!isTempKey(session)) {
      // 送信の入口: 未割当は断り、保留なら新しい会話へ移してから送る
      const pre = await ctx.services.sessions.beforeSend?.(session);
      if (pre && !pre.ok) throw new GraphQLError(pre.reason, { extensions: { code: "OPERATION_FAILED", reason: "send_refused" } });
    }
    const c = conv(ctx, session);
    if (!c) throw notConversation(session);
    // D18: 一時チャットは「/」で始まる発言（slash command・skill）を、版と command の名前で断る
    if (isTempKey(session)) {
      const v = tempOf(ctx)?.checkUserText(session, args.text);
      if (v && !v.ok) throw badInput(v.reason);
    }
    if (!c.supervisor) return { result: "not_running" };
    // B12: 起動の指示を渡している間（最初の turn の前）は client の発言を断る
    if (c.supervisor.inputLocked || ctx.services.sessions.conversationInputLocked?.(session)) return { result: "locked" };
    // B14: その session の添付だけを引く（他の session の id・大きすぎる画像は断る）
    let attachments: UserAttachment[] = [];
    try {
      attachments = await resolveAttachments({ workspace: ctx.services.workspace, session: mainOf(session) ?? session, ids: ids as string[] });
    } catch (e) {
      if (e instanceof AttachmentInputError) throw badInput(`attachmentIds: ${e.message}`);
      throw e;
    }
    if (c.supervisor.sendOutcome) return { result: await c.supervisor.sendOutcome(args.text, clientOf(ctx), attachments) };
    return { result: (await c.supervisor.send(args.text, clientOf(ctx), attachments)) ? "ok" : "not_running" };
  },
  answerAsk: async (_p, args, ctx) => {
    const session = sessionArg(args);
    if (typeof args.askId !== "string" || args.askId === "") throw badInput("askId: 空でない文字列");
    const c = conv(ctx, session);
    if (!c) throw notConversation(session);
    if (!c.askBroker) return { result: "unknown", decision: null, by: null, message: null };
    const reply = toAskReply(args.reply);
    if (!reply) return { result: "invalid", decision: null, by: null, message: "reply の形が違う（decision: allow | deny | answer）" };
    // 一時チャットの「main へ送る」確認: allow = 送る、それ以外 = やめる
    const stm = isTempKey(session) ? tempOf(ctx)?.sendToMain : undefined;
    if (stm && args.askId.startsWith("stm-")) {
      const r = await stm.answer(args.askId, reply.decision === "allow" ? "send" : "cancel", clientOf(ctx));
      if (r.ok) return { result: "ok", decision: reply.decision === "allow" && r.resolution === "sent" ? "allow" : "deny", by: null, message: r.resolution === "failed" && r.result && !r.result.ok ? r.result.reason : null, queued: r.result?.ok === true ? r.result.queued : null, resolution: r.resolution };
      if (r.reason === "already_resolved") return { result: "already_resolved", decision: r.resolution === "sent" ? "allow" : "deny", by: null, message: null, queued: null, resolution: r.resolution };
      return { result: "unknown", decision: null, by: null, message: null };
    }
    const r = c.askBroker.answer(args.askId, reply, clientOf(ctx));
    if (r.ok) return { result: "ok", decision: r.decision, by: null, message: null };
    if (r.reason === "already_resolved") return { result: "already_resolved", decision: r.decision, by: r.by, message: null };
    if (r.reason === "invalid") return { result: "invalid", decision: null, by: null, message: r.message };
    return { result: "unknown", decision: null, by: null, message: null };
  },
  setPermissionMode: async (_p, args, ctx) => {
    const session = sessionArg(args);
    if (typeof args.mode !== "string" || args.mode === "") throw badInput("mode: 空でない文字列");
    const c = conv(ctx, session);
    if (isTempKey(session)) throw new GraphQLError("一時チャットでは permission mode を変えられない", { extensions: { code: "OPERATION_FAILED", reason: "temp_chat_fixed_mode" } });
    if (!c) throw notConversation(session);
    if (!c.supervisor) throw controlFailed("set_permission_mode", { kind: "not_running", subtype: "set_permission_mode" });
    const r = await c.supervisor.setPermissionMode(args.mode);
    if (!r.ok) throw controlFailed("set_permission_mode", r);
    return true;
  },
  /** 会話の表示の session は記録を更新して control の set_model で今の claude に渡す（起こし直さない）。他は今の道（mutation.ts）のまま。 */
  setSessionModel: async (p, args, ctx) => {
    const name = typeof args.name === "string" ? args.name : "";
    const c = name ? conv(ctx, name) : undefined;
    // 止めた・眠った会話の session は記録だけ更新する（次の起動から反映。起こし直しは stream の道）
    if (!c?.supervisor) return mutationResolvers.setSessionModel(p, args, ctx);
    if (args.model != null && typeof args.model !== "string") throw badInput("model: 文字列");
    const model = typeof args.model === "string" && args.model !== "" ? args.model : null;
    const saved = await (mutationResolvers.setSessionModel(p, { name, model, restart: false }, ctx) as Promise<Record<string, unknown>>);
    const r = await c.supervisor.setModel(model ?? "default");
    if (!r.ok) {
      // claude が動いていない（送れなかった・終わっている。control の kind に not_running は無い）: 記録は保存済み。失敗にせず、次の起動から効く事を返す
      if (r.kind === "not_sent" || r.kind === "exited") {
        return { ...saved, modelRestarted: false, modelRestartReason: "claude が動いていない。次の起動から効く" };
      }
      throw controlFailed("set_model", r);
    }
    return { ...saved, modelRestarted: null, modelRestartReason: null };
  },
  interrupt: async (_p, args, ctx) => {
    const session = sessionArg(args);
    const c = conv(ctx, session);
    if (!c) throw notConversation(session);
    if (!c.supervisor) return false;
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
    subscribe: async (_p: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => {
      const session = sessionArg(args);
      await loaded(ctx);
      const c = conv(ctx, session);
      if (!c) throw notConversation(session);
      const after = typeof args.after === "number" ? args.after : 0;
      const epoch = typeof args.epoch === "string" ? args.epoch : c.hub.epoch;
      if (isTempKey(session)) {
        // 購読が 0 になると parked（10 分で閉じる）、戻れば active
        const t = tempOf(ctx);
        return listen<HubDelivery>((emit) => {
          t?.attach(session);
          const un = c.hub.subscribe(session, after, epoch, emit);
          return () => {
            un();
            t?.detach(session);
          };
        });
      }
      return listen<HubDelivery>((emit) => c.hub.subscribe(session, after, epoch, emit));
    },
    resolve: (payload: unknown) => toGql(payload as HubDelivery),
  },
};
