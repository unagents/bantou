<script setup lang="ts">
// 一時チャットを開く間と、開けなかった時の画面（琥珀の帯の下）。黙って main に戻らない。
// 5 秒を越えたら経った秒、20 秒を越えたら「やめる」。失敗は理由（3 行まで・押すと全文）と「もう一度開く」「戻る」。
import { ref } from "vue";
import { OPEN_SLOW_SEC, OPEN_VERY_SLOW_SEC } from "../../composables/tempChat";
defineProps<{ failed: boolean; seconds: number; reason?: string; retryable?: boolean }>();
const emit = defineEmits<{ reopen: []; back: []; cancel: [] }>();
const full = ref(false);
const btn = "flex min-h-11 min-w-11 items-center justify-center rounded-md border border-amber-500 px-4 text-sm text-amber-100 hover:bg-amber-900";
</script>

<template>
  <div v-if="failed" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-4 text-center" role="alert" data-testid="temp-open-failed">
    <p class="text-sm font-semibold text-amber-100">一時チャットを開けませんでした</p>
    <p v-if="reason" class="max-w-full text-xs text-amber-200/90 [overflow-wrap:anywhere]" :class="full ? 'whitespace-pre-wrap' : 'line-clamp-3'" data-testid="temp-open-failed-reason">{{ reason }}</p>
    <button v-if="reason && !full" type="button" class="min-h-11 min-w-11 px-3 text-xs text-amber-200 underline" data-testid="temp-open-failed-more" @click="full = true">全文を見る</button>
    <p class="text-xs text-(--color-cork-muted)">書いた文と写真は欄に残っています</p>
    <div class="flex gap-2">
      <button v-if="retryable" type="button" :class="btn" data-testid="temp-open-retry" @click="emit('reopen')">もう一度開く</button>
      <button type="button" :class="btn" data-testid="temp-open-back" @click="emit('back')">戻る</button>
    </div>
  </div>
  <div v-else class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-(--color-cork-muted)" data-testid="temp-opening">
    <p>開いています…<span v-if="seconds >= OPEN_SLOW_SEC" data-testid="temp-opening-sec">（{{ seconds }}秒）</span></p>
    <template v-if="seconds >= OPEN_VERY_SLOW_SEC">
      <p class="text-amber-100" data-testid="temp-opening-slow">時間がかかっています</p>
      <button type="button" :class="btn" data-testid="temp-open-cancel" @click="emit('cancel')">やめる</button>
    </template>
  </div>
</template>
