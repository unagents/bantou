<script setup lang="ts">
// 一時チャットが外で閉じられた時（別の画面の「戻る」・center の起こし直し）に、会話の欄へ出す。入力欄の文は残る。
import { TEMP_CLOSED_TEXT } from "../../composables/tempChat";
const emit = defineEmits<{ reopen: [] }>();
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center" role="status" data-testid="temp-closed">
    <p class="text-sm text-amber-100" data-testid="temp-closed-text">{{ TEMP_CLOSED_TEXT }}</p>
    <button type="button" class="flex min-h-11 min-w-11 items-center justify-center rounded-md border border-amber-500 px-4 text-sm text-amber-100 hover:bg-amber-900" data-testid="temp-reopen" @click="emit('reopen')">開き直す</button>
  </div>
</template>
