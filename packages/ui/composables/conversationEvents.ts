// 会話の store の event を読む口（StatusBar・Composer が使う）。
import { computed, type ComputedRef, type Ref } from "vue";
import type { ConversationStore } from "./conversationStore";
import type { ConversationEvent } from "../types/conversation";

/** store の events は同じ配列に push されるため、そのまま返すと下流の computed が動かない。version を読み、毎回新しい配列を返す。 */
export function sessionEventsOf(store: ConversationStore, version: Ref<number>, session: () => string): ComputedRef<ConversationEvent[]> {
  return computed(() => {
    void version.value;
    return store.get(session())?.events.slice() ?? [];
  });
}
