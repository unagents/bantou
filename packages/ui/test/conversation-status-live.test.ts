import assert from "node:assert/strict";
import { test } from "node:test";
import { computed, shallowRef } from "vue";
import type { ConversationApi } from "../api/conversation";
import { sessionEventsOf } from "../composables/conversationEvents";
import { canInterrupt, contextLabelOf, queuedCountOf, statusOf } from "../composables/conversationInput";
import { createConversationStore } from "../composables/conversationStore";
import type { ConversationEvent, ConversationLiveItem } from "../types/conversation";

// 一覧の知らせ（Session の更新）を送らず、会話の event だけで帯の値が変わる事。StatusBar・Composer と同じ式。
test("会話の event だけで 待機→作業中→問い待ち→作業中→待機・context・待ち・割り込み が変わる", async () => {
  let onItem: (i: ConversationLiveItem) => void = () => {};
  const api: ConversationApi = {
    async page() { return { events: [], oldestSeq: null, headSeq: 0, epoch: "e", hasOlder: false, truncatedBefore: false, partial: [] }; },
    subscribe(_s, _v, h) { onItem = h.onItem; return () => {}; },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk() { return { result: "ok" as const }; },
    async pendingAsks() { return []; },
  };
  const store = createConversationStore(api);
  const version = shallowRef(0);
  store.onChange(() => { version.value++; });
  await store.open("s");

  const events = sessionEventsOf(store, version, () => "s");
  const status = computed(() => statusOf(null, events.value));
  const queued = computed(() => queuedCountOf(events.value));
  const label = computed(() => contextLabelOf(status.value.context));
  const interrupt = computed(() => canInterrupt(status.value.work));

  let seq = 0;
  const push = (e: Record<string, unknown>) => onItem({ seq: ++seq, at: seq, sessionId: "s", ...e } as unknown as ConversationEvent);
  assert.equal(status.value.work, null);
  push({ kind: "status", state: "running", model: "m", permissionMode: "default" });
  assert.equal(status.value.work, "working");
  assert.equal(interrupt.value, true);
  push({ kind: "ask", askId: "a1" });
  assert.equal(status.value.work, "waiting_ask");
  assert.equal(interrupt.value, false);
  push({ kind: "ask_resolved", askId: "a1" });
  assert.equal(status.value.work, "working");
  push({ kind: "context", totalTokens: 5000, percentage: 12 });
  assert.equal(label.value, "context 12%（5k）");
  push({ kind: "user_message", text: "x", from: { kind: "desktop" }, queued: true });
  assert.equal(queued.value, 1);
  push({ kind: "turn_end", outcome: "success" });
  assert.equal(status.value.work, null); // turn 終端のあとは作業中でなくなる（待機は Session の activity が補う）
  assert.equal(interrupt.value, false);
});

test("一時チャット: 開いた直後と turn_end の後は待機（main の activity が無くても）", () => {
  const ev = (e: Record<string, unknown>, seq: number) => ({ seq, at: seq, sessionId: "s", ...e }) as unknown as ConversationEvent;
  assert.equal(statusOf(null, [], true).work, "idle");
  assert.equal(statusOf(null, [], false).work, null);
  const run = [ev({ kind: "status", state: "running" }, 1)];
  assert.equal(statusOf(null, run, true).work, "working");
  assert.equal(statusOf(null, [...run, ev({ kind: "turn_end" }, 2)], true).work, "idle");
});
