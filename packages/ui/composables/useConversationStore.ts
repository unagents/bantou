// 会話の表示の store（画面の側。設計 3.4.3）。芯は conversationStore.ts。ここは本物の api と Vue の反応で包む。
import { shallowRef, triggerRef } from "vue";
import { createConversationApi } from "../api/conversation";
import { graphql } from "../api/graphql";
import { createConversationStore, type ConversationStore } from "./conversationStore";

let store: ConversationStore | null = null;
const version = shallowRef(0);

/** 全画面で 1 つの store。`version` は手元が変わる度に増える（computed の依存に使う）。 */
export function useConversationStore() {
  if (!store) {
    store = createConversationStore(createConversationApi(graphql));
    store.onChange(() => {
      version.value++;
      triggerRef(version);
    });
  }
  return { store, version };
}
