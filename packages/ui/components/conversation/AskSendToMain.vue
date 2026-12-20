<script setup lang="ts">
// 一時チャットの「main に送りますか」の確認（send_to_main）。「送る」「やめる」の 2 つだけ（「いつも許可」は出さない）。
// 決まった後は釦を消して 1 つの文にする。答えの済んだ印は module に持ち、読み直して作り直されても押せる形に戻らない。
import type { AskEvent, AskResolvedEvent } from "../../composables/conversationView";
import { permissionReply, sendToMainLineOf, sendToMainStateOf, sendToMainTextOf } from "../../composables/conversationAsk";
import type { AskResolvedBody } from "../../types/conversation";
import { useConversationStore } from "../../composables/useConversationStore";

const props = defineProps<{ session: string; ask: AskEvent; resolved?: AskResolvedEvent; conflict?: { decision: AskResolvedBody["decision"] } | null }>();
const { store } = useConversationStore();
const local = useState<Record<string, { decision: AskResolvedBody["decision"]; reason: string | null; queued: boolean; resolution: string | null }>>("send-to-main-answered", () => ({}));
const sending = ref(false);
const error = ref<string | null>(null);
const text = computed(() => sendToMainTextOf(props.ask.input));
const mine = computed(() => local.value[props.ask.askId]);
const decision = computed(() => props.resolved?.decision ?? props.conflict?.decision ?? mine.value?.decision ?? null);
const queued = computed(() => props.resolved?.queued ?? mine.value?.queued ?? false);
const state = computed(() => sendToMainStateOf({ decision: decision.value, queued: queued.value }));
const line = computed(() => sendToMainLineOf(state.value, mine.value?.reason ?? null, props.resolved?.resolution ?? mine.value?.resolution ?? null));

async function answer(allow: boolean) {
  if (sending.value || state.value !== "pending") return;
  sending.value = true;
  error.value = null;
  try {
    const r = await store.answerAsk(props.session, props.ask.askId, permissionReply(allow ? "allow" : "deny"));
    if (r.result === "ok") {
      // center の答え: decision = allow（送れた）/ deny（やめた・送れなかった。送れなかった理由は message）
      local.value = { ...local.value, [props.ask.askId]: { decision: r.decision === "allow" ? "allow" : r.message ? "cancelled" : "deny", reason: r.message ?? null, queued: r.queued === true, resolution: r.resolution ?? null } };
    } else if (r.result === "unknown") error.value = "この確認はもうありません（期限切れ、または一時チャットが閉じました）";
    else if (r.result === "invalid") error.value = r.message ?? "答えの形が合いません";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div data-testid="ask-send-to-main" :data-state="state">
    <div class="font-medium" data-testid="ask-stm-title">main に送りますか</div>
    <div class="mt-1 max-h-[168px] overflow-auto whitespace-pre-wrap rounded bg-(--color-cork-elevated) p-2 text-xs [overflow-wrap:anywhere]" data-testid="ask-stm-text">{{ text }}</div>
    <div v-if="state === 'pending'" class="mt-2 flex flex-wrap items-center gap-2">
      <UButton size="xs" class="min-h-11 min-w-11" :disabled="sending" data-testid="ask-stm-send" @click="answer(true)">送る</UButton>
      <UButton size="xs" class="min-h-11 min-w-11" color="neutral" variant="outline" :disabled="sending" data-testid="ask-stm-cancel" @click="answer(false)">やめる</UButton>
    </div>
    <div v-else class="mt-2 text-xs text-(--color-cork-muted)" data-testid="ask-stm-result">{{ line }}</div>
    <div v-if="error" class="mt-1 text-xs text-red-500" data-testid="ask-stm-error">{{ error }}</div>
  </div>
</template>
