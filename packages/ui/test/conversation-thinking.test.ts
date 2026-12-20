// 進行中の思考（partial の thinking）: 「考え中」の行になり、確定した thinking の block で消える。古い center には項目なしで聞き直す。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationApi } from "../api/conversation";
import { createConversationApi, fromGql, Q_CONVERSATION_PAGE, Q_CONVERSATION_PAGE_OLD } from "../api/conversation";
import { GraphqlError, type GraphqlClient } from "../api/graphql-client";
import { createConversationStore } from "../composables/conversationStore";
import { rowsOf } from "../composables/conversationView";
import type { ConversationLiveItem, ConversationPage, PartialEvent } from "../types/conversation";

const emptyPage = (partial: PartialEvent[] = []): ConversationPage => ({ events: [], oldestSeq: null, headSeq: 0, epoch: "e1", hasOlder: false, truncatedBefore: false, partial });

function fakeApi(page: ConversationPage) {
  let onItem: ((i: ConversationLiveItem) => void) | undefined;
  const api: ConversationApi = {
    async page() { return page; },
    subscribe(_session, _vars, h) {
      onItem = h.onItem;
      return () => {};
    },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk() { return { result: "ok" as const }; },
    async pendingAsks() { return []; },
  };
  return { api, emit: (i: ConversationLiveItem) => onItem!(i) };
}

test("fromGql: partial の thinking を写す（無ければ付けない）", () => {
  assert.deepEqual(fromGql({ kind: "partial", seq: null, at: null, sessionId: "x", data: { messageId: "m", index: 0, textDelta: "", thinking: true } }),
    { kind: "partial", sessionId: "x", messageId: "m", index: 0, textDelta: "", thinking: true });
  assert.deepEqual(fromGql({ kind: "partial", seq: null, at: null, sessionId: "x", data: { messageId: "m", index: 0, textDelta: "d" } }),
    { kind: "partial", sessionId: "x", messageId: "m", index: 0, textDelta: "d" });
});

test("思考の partial は文が空でも「考え中」の行になり、確定した thinking の block で消える", async () => {
  const c = fakeApi(emptyPage());
  const st = createConversationStore(c.api);
  await st.open("a");
  c.emit({ kind: "partial", sessionId: "a", messageId: "m1", index: 0, textDelta: "", thinking: true });
  const s = st.get("a")!;
  assert.deepEqual(s.partials.get("m1:0"), { messageId: "m1", index: 0, text: "", thinking: true });
  let rows = rowsOf(s.events, s.partials);
  const row = rows.at(-1)!;
  assert.ok(row.type === "partial" && row.partial.thinking === true && row.partial.text === "");
  c.emit({ kind: "assistant_block", seq: 1, at: 1, sessionId: "a", messageId: "m1", index: 0, block: "thinking", text: "plan" });
  assert.equal(st.get("a")!.partials.size, 0);
  rows = rowsOf(st.get("a")!.events, st.get("a")!.partials);
  assert.equal(rows.some((r) => r.type === "partial"), false);
  // 続く本文の partial は普通の行（thinking が付かない）
  c.emit({ kind: "partial", sessionId: "a", messageId: "m1", index: 1, textDelta: "answer" });
  const next = rowsOf(st.get("a")!.events, st.get("a")!.partials).at(-1)!;
  assert.ok(next.type === "partial" && next.partial.thinking === undefined && next.partial.text === "answer");
});

test("文も thinking も無い partial は行にしない", () => {
  assert.deepEqual(rowsOf([], new Map([["m:0", { messageId: "m", index: 0, text: "" }]])), []);
});

test("開いた時の頁に付いた思考の partial も「考え中」の行になる", async () => {
  const c = fakeApi(emptyPage([{ kind: "partial", sessionId: "a", messageId: "m1", index: 0, textDelta: "", thinking: true }]));
  const st = createConversationStore(c.api);
  await st.open("a");
  const s = st.get("a")!;
  const row = rowsOf(s.events, s.partials).at(-1)!;
  assert.ok(row.type === "partial" && row.partial.thinking === true);
});

test("頁の問い合わせ: thinking を知らない古い center には、項目なしの文で聞き直し、以後はその文で聞く", async () => {
  const docs: string[] = [];
  const answer = { conversationPage: { events: [], oldestSeq: null, headSeq: 0, epoch: "e", hasOlder: false, truncatedBefore: false, partial: [{ sessionId: "a", messageId: "m", index: 0, textDelta: "x" }] } };
  const client = {
    async request(doc: string) {
      docs.push(doc);
      if (doc === Q_CONVERSATION_PAGE) throw new GraphqlError('Cannot query field "thinking" on type "PartialGql".', "GRAPHQL_VALIDATION_FAILED");
      return answer;
    },
    subscribe() { return () => {}; },
  } as unknown as GraphqlClient;
  const api = createConversationApi(client);
  assert.deepEqual((await api.page("a", null)).partial, [{ kind: "partial", sessionId: "a", messageId: "m", index: 0, textDelta: "x" }]);
  await api.page("a", null);
  assert.deepEqual(docs, [Q_CONVERSATION_PAGE, Q_CONVERSATION_PAGE_OLD, Q_CONVERSATION_PAGE_OLD]);
});

test("頁の問い合わせ: 新しい center の thinking を写す。他の失敗は聞き直さずそのまま投げる", async () => {
  const ok = { async request() { return { conversationPage: { events: [], oldestSeq: null, headSeq: 0, epoch: "e", hasOlder: false, truncatedBefore: false, partial: [{ sessionId: "a", messageId: "m", index: 0, textDelta: "", thinking: true }, { sessionId: "a", messageId: "m", index: 1, textDelta: "t", thinking: null }] } }; }, subscribe() { return () => {}; } } as unknown as GraphqlClient;
  assert.deepEqual((await createConversationApi(ok).page("a", null)).partial, [
    { kind: "partial", sessionId: "a", messageId: "m", index: 0, textDelta: "", thinking: true },
    { kind: "partial", sessionId: "a", messageId: "m", index: 1, textDelta: "t" },
  ]);
  let n = 0;
  const down = { async request() { n++; throw new Error("fetch failed"); }, subscribe() { return () => {}; } } as unknown as GraphqlClient;
  await assert.rejects(createConversationApi(down).page("a", null), /fetch failed/);
  assert.equal(n, 1);
});
