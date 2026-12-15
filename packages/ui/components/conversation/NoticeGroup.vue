<script setup lang="ts">
// 続く system の通知の 1 行「通知 N 件」。開くと 1 件 1 行（種類: 中身）。開閉は親が持つ。
import type { NoticeOf } from "../../composables/conversationView";
import { noticeLineOf } from "../../composables/systemNotice";

defineProps<{ notices: NoticeOf[]; open: boolean }>();
const emit = defineEmits<{ (e: "toggle"): void }>();
</script>

<template>
  <div class="text-xs text-(--color-cork-muted)" data-testid="notice-group">
    <button type="button" class="flex w-full min-w-0 items-center gap-2 text-left max-lg:min-h-10" :aria-expanded="open" data-testid="notice-group-line" @click="emit('toggle')">
      <span class="shrink-0" aria-hidden="true">{{ open ? "▾" : "▸" }}</span>
      <span class="min-w-0 truncate">通知 {{ notices.length }} 件</span>
    </button>
    <div v-if="open" class="mt-1 space-y-1 border-l border-(--color-cork-elevated) pl-3" data-testid="notice-group-list">
      <div v-for="n in notices" :key="n.seq" class="font-mono [overflow-wrap:anywhere]" data-testid="notice-group-item">{{ noticeLineOf(n) }}</div>
    </div>
  </div>
</template>
