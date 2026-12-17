<script setup lang="ts">
// 一時チャットの印（小さい）。keyboard で上の帯（TempChatBand）が隠れている間だけ、入力欄の外（上）に出す。
import { inject, ref, type Ref } from "vue";

const hidden = inject<Readonly<Ref<boolean>>>("keyboardHidden", ref(false));
</script>

<template>
  <div v-if="hidden" class="flex h-5 shrink-0 items-center justify-center bg-amber-950 text-xs leading-5 text-amber-200" role="status" data-testid="temp-key-marker">一時チャット</div>
</template>
