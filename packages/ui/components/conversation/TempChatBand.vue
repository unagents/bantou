<script setup lang="ts">
// 一時チャットの帯（琥珀）。常設と見分ける。「戻る」は 44px。
import { TEMP_NOTE } from "../../composables/tempChat";
defineProps<{ starting?: boolean }>();
const emit = defineEmits<{ back: [] }>();
</script>

<template>
  <div class="flex shrink-0 items-center gap-2 border-b-2 border-amber-500 bg-amber-950 px-3 text-amber-100" role="status" data-testid="temp-band">
    <div class="min-w-0 flex-1 py-1">
      <p class="text-sm font-semibold" data-testid="temp-band-title">一時チャット<span v-if="starting" class="ml-2 text-xs font-normal" data-testid="temp-starting">準備しています…</span></p>
      <p class="text-xs text-amber-200/80 [overflow-wrap:anywhere]">{{ TEMP_NOTE }}</p>
    </div>
    <button type="button" class="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md border border-amber-500 px-3 text-sm hover:bg-amber-900" aria-label="一時チャットから戻る" data-testid="temp-back" @click="emit('back')">
      <UIcon name="i-lucide-arrow-left" class="size-4" aria-hidden="true" />戻る
    </button>
  </div>
</template>
