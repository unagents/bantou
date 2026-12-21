<script setup lang="ts">
// 問いの行（設計 6、計画 UI4）。種類で AskPermission / AskQuestion / AskPlan を出し、確定したら釦を消して「誰が・何を」を出す。
// 自分の答えが already_resolved なら「先に <誰> が <何> と答えた」。
import type { AskEvent, AskResolvedEvent } from "../../composables/conversationView";
import type { AskReply } from "../../types/conversation";
import { askBusyOf, askKindOf, awaitsResolvedAfter, conflictLineOf, resolvedLineOf } from "../../composables/conversationAsk";
import { useConversationStore } from "../../composables/useConversationStore";
import { isTempKey } from "../../composables/tempChat";
import AskPermission from "./AskPermission.vue";
import AskQuestion from "./AskQuestion.vue";
import AskPlan from "./AskPlan.vue";
import AskSendToMain from "./AskSendToMain.vue";

const props = defineProps<{ session: string; ask: AskEvent; resolved?: AskResolvedEvent }>();
const { store, version } = useConversationStore();
const kind = computed(() => askKindOf(props.ask));
const sending = ref(false);
/** ok で送れて、ask_resolved が届くまでの間（釦を押せなくする） */
const awaiting = ref(false);
const error = ref<string | null>(null);
const conflict = computed(() => {
  void version.value;
  return store.get(props.session)?.askConflicts.get(props.ask.askId) ?? null;
});
const done = computed(() => !!props.resolved || !!conflict.value);
const busy = computed(() => askBusyOf({ sending: sending.value, awaiting: awaiting.value, done: done.value }));

async function answer(reply: AskReply) {
  if (busy.value) return;
  sending.value = true;
  error.value = null;
  try {
    const r = await store.answerAsk(props.session, props.ask.askId, reply);
    awaiting.value = awaitsResolvedAfter(r.result);
    if (r.result === "unknown") error.value = "この問いはもうありません";
    else if (r.result === "invalid") error.value = r.message ?? "答えの形が合いません";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div class="rounded border border-(--color-cork-elevated) p-2 text-sm" data-testid="ask" :data-kind="kind" :data-resolved="done ? 'true' : undefined">
    <AskQuestion v-if="kind === 'question'" :ask="ask" :done="done" :sending="sending || awaiting" @answer="answer" />
    <AskPlan v-else-if="kind === 'plan'" :ask="ask" :done="done" :sending="sending || awaiting" @answer="answer" />
    <AskSendToMain v-else-if="kind === 'send_to_main'" :session="session" :ask="ask" :resolved="resolved" :conflict="conflict" />
    <AskPermission v-else :temp="isTempKey(session)" :ask="ask" :done="done" :sending="sending || awaiting" @answer="answer" />
    <template v-if="kind !== 'send_to_main'">
      <div v-if="conflict" class="mt-1 text-xs text-(--color-cork-muted)" data-testid="ask-conflict">{{ conflictLineOf(conflict, kind) }}</div>
      <div v-else-if="resolved" class="mt-1 text-xs text-(--color-cork-muted)" data-testid="ask-resolved">{{ resolvedLineOf(resolved, kind) }}</div>
      <div v-if="error" class="mt-1 text-xs text-red-500" data-testid="ask-error">{{ error }}</div>
    </template>
  </div>
</template>
