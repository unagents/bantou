// 会話の表示の api（center の GraphQL: conversationPage・conversation・sendMessage・interrupt。設計 3.2・計画 C1/UI1）。
import type { AnswerAskResult, AskReply, ConversationEvent, ConversationLiveItem, ConversationPage, PartialEvent, PendingAsk, SendMessageResult } from "../types/conversation";
import type { GraphqlClient, SubscribeHandlers } from "./graphql-client";
import { isSchemaRejection } from "./session-changes-util";

const EVENT_FIELDS = "kind seq at sessionId data";
const PARTIAL_FIELDS = "sessionId messageId index textDelta";

const pageDoc = (partialFields: string) => `query ConversationPage($session: String!, $before: Int, $limit: Int) { conversationPage(session: $session, before: $before, limit: $limit) { events { ${EVENT_FIELDS} } oldestSeq headSeq epoch hasOlder truncatedBefore partial { ${partialFields} } } }`;
export const Q_CONVERSATION_PAGE = pageDoc(`${PARTIAL_FIELDS} thinking`);
/** PartialGql に thinking が無い古い center 向け（Q_CONVERSATION_PAGE が断られた時に使う）。 */
export const Q_CONVERSATION_PAGE_OLD = pageDoc(PARTIAL_FIELDS);
export const S_CONVERSATION = `subscription Conversation($session: String!, $after: Int!, $epoch: String) { conversation(session: $session, after: $after, epoch: $epoch) { ${EVENT_FIELDS} } }`;
export const M_SEND_MESSAGE = "mutation SendMessage($session: String!, $text: String!, $attachmentIds: [String!]) { sendMessage(session: $session, text: $text, attachmentIds: $attachmentIds) { result } }";
export const M_INTERRUPT = "mutation Interrupt($session: String!) { interrupt(session: $session) }";
export const M_ANSWER_ASK = "mutation AnswerAsk($session: String!, $askId: String!, $reply: AskReplyInput!) { answerAsk(session: $session, askId: $askId, reply: $reply) { result decision by message queued resolution } }";
export const Q_PENDING_ASKS = "query PendingAsks($session: String!) { pendingAsks(session: $session) { askId data } }";

/** GraphQL の ConversationEventGql（kind・seq・at・sessionId + data）。partial は seq・at が null。 */
export interface ConversationEventGql {
  kind: string;
  seq: number | null;
  at: number | null;
  sessionId: string;
  data: Record<string, unknown> | null;
}

interface PartialGql {
  sessionId: string;
  messageId: string;
  index: number;
  textDelta: string;
  thinking?: boolean | null;
}

/** GraphQL の 1 件 → 画面の型（data の中身を頭に広げる）。 */
export function fromGql(e: ConversationEventGql): ConversationLiveItem {
  const data = e.data ?? {};
  if (e.kind === "partial") {
    return { kind: "partial", sessionId: e.sessionId, messageId: String(data.messageId ?? ""), index: Number(data.index ?? 0), textDelta: String(data.textDelta ?? ""), ...(data.thinking === true ? { thinking: true } : {}) };
  }
  return { ...data, kind: e.kind, seq: e.seq ?? 0, at: e.at ?? 0, sessionId: e.sessionId } as ConversationEvent;
}

const partialOf = (p: PartialGql): PartialEvent => ({ kind: "partial", sessionId: p.sessionId, messageId: p.messageId, index: p.index, textDelta: p.textDelta, ...(p.thinking === true ? { thinking: true } : {}) });

/** store が使う口（test では偽物を渡す）。 */
export interface ConversationApi {
  page(session: string, before: number | null, limit?: number): Promise<ConversationPage>;
  /** after より後の確定と partial。`after`・`epoch` は (再) 接続の度に読む。止める関数を返す。 */
  subscribe(
    session: string,
    vars: () => { after: number; epoch: string | null },
    handlers: { onItem(item: ConversationLiveItem): void; onOpen?(reconnected: boolean): void; onStatus?: SubscribeHandlers<unknown>["onStatus"] },
  ): () => void;
  sendMessage(session: string, text: string, attachmentIds?: string[]): Promise<SendMessageResult>;
  interrupt(session: string): Promise<boolean>;
  /** 問いに答える（UI4）。 */
  answerAsk(session: string, askId: string, reply: AskReply): Promise<AnswerAskResult>;
  /** 待っている問い（開いた時に event の ask と合わせる。UI4）。 */
  pendingAsks(session: string): Promise<PendingAsk[]>;
}

export function createConversationApi(client: GraphqlClient): ConversationApi {
  /** center が PartialGql の thinking を知らない（古い）と分かった後は、古い文で聞く。 */
  let oldPage = false;
  return {
    async page(session, before, limit) {
      type PageAnswer = { conversationPage: Omit<ConversationPage, "events" | "partial"> & { events: ConversationEventGql[]; partial: PartialGql[] } };
      const vars = { session, before, ...(limit !== undefined ? { limit } : {}) };
      let r: PageAnswer;
      try {
        r = await client.request<PageAnswer>(oldPage ? Q_CONVERSATION_PAGE_OLD : Q_CONVERSATION_PAGE, vars);
      } catch (e) {
        if (oldPage || !isSchemaRejection(e)) throw e;
        oldPage = true;
        r = await client.request<PageAnswer>(Q_CONVERSATION_PAGE_OLD, vars);
      }
      const p = r.conversationPage;
      return { ...p, events: p.events.map(fromGql).filter((e): e is ConversationEvent => e.kind !== "partial"), partial: p.partial.map(partialOf) };
    },
    subscribe(session, vars, h) {
      return client.subscribe<{ conversation: ConversationEventGql }>(S_CONVERSATION, () => ({ session, ...vars() }), {
        onNext: (d) => h.onItem(fromGql(d.conversation)),
        onOpen: h.onOpen,
        onStatus: h.onStatus,
      });
    },
    async sendMessage(session, text, attachmentIds) {
      const r = await client.request<{ sendMessage: { result: SendMessageResult } }>(M_SEND_MESSAGE, { session, text, attachmentIds: attachmentIds ?? null });
      return r.sendMessage.result;
    },
    async interrupt(session) {
      const r = await client.request<{ interrupt: boolean }>(M_INTERRUPT, { session });
      return r.interrupt;
    },
    async answerAsk(session, askId, reply) {
      const r = await client.request<{ answerAsk: AnswerAskResult }>(M_ANSWER_ASK, { session, askId, reply });
      return r.answerAsk;
    },
    async pendingAsks(session) {
      const r = await client.request<{ pendingAsks: { askId: string; data: Record<string, unknown> | null }[] }>(Q_PENDING_ASKS, { session });
      return r.pendingAsks.map((p) => ({ ...(p.data ?? {}), askId: p.askId }) as PendingAsk);
    },
  };
}
