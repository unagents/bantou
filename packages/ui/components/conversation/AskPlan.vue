<script setup lang="ts">
// ExitPlanMode（設計 6）。plan の Markdown と 承認 / 差し戻し（理由を任意で）。
import MarkdownView from "../MarkdownView.vue";
import type { AskEvent } from "../../composables/conversationView";
import type { AskReply } from "../../types/conversation";
import { planReply } from "../../composables/conversationAsk";

const props = defineProps<{ ask: AskEvent; done: boolean; sending: boolean }>();
const emit = defineEmits<{ (e: "answer", reply: AskReply): void }>();
const plan = computed(() => {
  const p = (props.ask.input as { plan?: unknown } | null)?.plan;
  return typeof p === "string" ? p : "";
});
const rejecting = ref(false);
const reason = ref("");
</script>

<template>
  <div data-testid="ask-plan">
    <div class="text-xs text-(--color-cork-muted)">plan</div>
    <MarkdownView :source="plan" />
    <div v-if="!done" class="mt-2 flex flex-wrap items-center gap-2">
      <UButton size="xs" :disabled="sending" data-testid="ask-plan-approve" @click="emit('answer', planReply(true))">承認</UButton>
      <UButton v-if="!rejecting" size="xs" color="neutral" variant="outline" :disabled="sending" data-testid="ask-plan-reject" @click="rejecting = true">差し戻し</UButton>
      <template v-else>
        <UInput v-model="reason" size="xs" placeholder="理由（任意）" data-testid="ask-plan-reason" />
        <UButton size="xs" color="neutral" :disabled="sending" data-testid="ask-plan-reject-send" @click="emit('answer', planReply(false, reason))">差し戻す</UButton>
      </template>
    </div>
  </div>
</template>
