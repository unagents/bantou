<script setup lang="ts">
// 応答の block（設計 3.4.3・6）。Markdown は MarkdownView（生の HTML は無効）。streaming の partial も同じ形で、文が足される度に描き直す。
// thinking は畳んだ 1 行。code の色づけは後で足す（今は素の code）。
import MarkdownView from "../MarkdownView.vue";

const props = defineProps<{ text: string; block?: "text" | "thinking"; streaming?: boolean }>();
const isThinking = computed(() => props.block === "thinking");
</script>

<template>
  <div class="text-sm" data-testid="message-assistant" :data-streaming="streaming ? 'true' : undefined">
    <details v-if="isThinking" class="text-(--color-cork-muted)">
      <summary class="cursor-pointer text-xs">thinking</summary>
      <div class="whitespace-pre-wrap break-words text-xs">{{ text }}</div>
    </details>
    <MarkdownView v-else :source="text" />
    <span v-if="streaming" class="ml-1 inline-block animate-pulse text-(--color-cork-muted)" aria-hidden="true">▍</span>
  </div>
</template>
