<script setup lang="ts">
import type { EnterMode } from "../../composables/composerEnterMode";
defineProps<{ mode: EnterMode }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <!-- Enter の動きの切り替え。mousedown で focus を奪わない（画面の keyboard を閉じない）。 -->
  <button
    type="button"
    class="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full bg-slate-800 px-2.5 text-xs text-slate-100 shadow-md hover:bg-slate-700"
    :aria-pressed="mode === 'newline' ? 'true' : 'false'"
    aria-label="Enter で改行"
    :title="mode === 'newline' ? 'Enter で改行（Cmd/Ctrl+Enter か釦で送信）' : 'Enter で送信（Shift+Enter で改行）'"
    data-testid="composer-enter-mode"
    :data-mode="mode"
    @mousedown.prevent
    @click="$emit('toggle')"
  >
    <UIcon name="i-lucide-corner-down-left" class="size-4 shrink-0" />
    <span class="whitespace-nowrap" data-testid="composer-enter-mode-label">{{ mode === "newline" ? "改行" : "送信" }}</span>
  </button>
</template>
