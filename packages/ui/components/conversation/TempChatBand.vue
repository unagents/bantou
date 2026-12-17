<script setup lang="ts">
// 一時チャットの帯（琥珀）。常設と見分ける。1 段・下の線を含めて 28px。「戻る」は見た目 24px、押せる範囲は下へ広げて 44px
// （スマホ・iPad の coarse のみ。下の model と context の行へ重なる。上の切り替えには重ならない）。
defineProps<{ starting?: boolean }>();
const emit = defineEmits<{ back: [] }>();
</script>

<template>
  <div class="temp-band relative z-10 box-border flex h-7 shrink-0 items-start gap-2 border-b-2 border-amber-500 bg-amber-950 px-3 text-amber-100" role="status" data-testid="temp-band">
    <p class="flex h-6 min-w-0 flex-1 items-center gap-2 truncate pt-px text-xs font-semibold leading-none" data-testid="temp-band-title">一時チャット<span v-if="starting" class="font-normal" data-testid="temp-starting">開いています…</span></p>
    <button type="button" class="flex min-w-11 shrink-0 items-start justify-center pt-px [@media(pointer:coarse)]:-mb-[18px] [@media(pointer:coarse)]:h-11" aria-label="一時チャットから戻る" data-testid="temp-back" @click="emit('back')">
      <span class="flex h-6 items-center gap-1 rounded px-2 text-xs leading-none hover:bg-amber-900"><UIcon name="i-lucide-arrow-left" class="size-3.5" aria-hidden="true" />戻る</span>
    </button>
  </div>
</template>

<style>
/* 「戻る」の押せる範囲が帯の下へ出る。KeyboardCollapse の overflow:hidden は、畳んでいない間だけ外す。
   出てくる途中（KeyboardCollapse と同じ 200ms）は、帯が下の行へはみ出して見えないように切る */
.kbd-collapse:not([data-hidden]) > .kbd-collapse-inner:has(> .temp-band) { overflow: visible; animation: temp-band-clip 200ms; }
@keyframes temp-band-clip { from, to { clip-path: inset(0); } }
</style>
