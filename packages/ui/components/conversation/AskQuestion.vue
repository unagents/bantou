<script setup lang="ts">
// AskUserQuestion（設計 6）。質問ごとの選択肢（複数選択の可否）を選び、answers（質問の文 → 選んだ label）で送る。
import type { AskEvent } from "../../composables/conversationView";
import type { AskReply } from "../../types/conversation";
import { questionReply, questionsComplete, questionsOf, toggleChoice } from "../../composables/conversationAsk";

const props = defineProps<{ ask: AskEvent; done: boolean; sending: boolean }>();
const emit = defineEmits<{ (e: "answer", reply: AskReply): void }>();
const questions = computed(() => questionsOf(props.ask.input));
const picked = ref<string[][]>([]);
const complete = computed(() => questionsComplete(questions.value, picked.value));

function pick(i: number, label: string, multi: boolean) {
  const next = [...picked.value];
  next[i] = toggleChoice(next[i] ?? [], label, multi);
  picked.value = next;
}
</script>

<template>
  <div data-testid="ask-question">
    <div v-for="(q, i) in questions" :key="i" class="mb-2">
      <div class="font-medium">
        <span v-if="q.header" class="mr-1 text-xs text-(--color-cork-muted)">{{ q.header }}</span>{{ q.question }}
        <span v-if="q.multiSelect" class="text-xs text-(--color-cork-muted)">（複数可）</span>
      </div>
      <div class="mt-1 flex flex-wrap gap-1">
        <UButton
          v-for="o in q.options"
          :key="o.label"
          size="xs"
          :variant="picked[i]?.includes(o.label) ? 'solid' : 'outline'"
          color="neutral"
          :disabled="done || sending"
          :title="o.description"
          data-testid="ask-option"
          @click="pick(i, o.label, q.multiSelect)"
        >{{ o.label }}</UButton>
      </div>
    </div>
    <UButton v-if="!done" size="xs" :disabled="sending || !complete" data-testid="ask-answer" @click="emit('answer', questionReply(questions, picked))">答える</UButton>
  </div>
</template>
