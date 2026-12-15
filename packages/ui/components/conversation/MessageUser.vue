<script setup lang="ts">
// 利用者の発言（設計 3.4.3）。待ちの印（queued）と送り手の印（from: desktop / web / peer）。
import type { UserMessageBody } from "../../types/conversation";

const props = defineProps<{ message: Pick<UserMessageBody, "text" | "from" | "queued"> & Partial<Pick<UserMessageBody, "attachments">> }>();
const fromLabel = computed(() => props.message.from.label ?? props.message.from.kind);
</script>

<template>
  <div class="flex justify-end" data-testid="message-user">
    <div class="max-w-[85%] rounded-lg bg-(--color-cork-elevated) px-3 py-2 text-sm">
      <div class="mb-1 flex items-center gap-2 text-xs text-(--color-cork-muted)">
        <span data-testid="message-user-from">{{ fromLabel }}</span>
        <UBadge v-if="message.queued" size="sm" variant="subtle" color="neutral" data-testid="message-user-queued">待ち</UBadge>
      </div>
      <div v-if="message.text.trim() !== ''" class="whitespace-pre-wrap break-words">{{ message.text }}</div>
      <ul v-if="message.attachments?.length" class="mt-1 flex flex-wrap gap-1" data-testid="message-user-attachments">
        <li v-for="a in message.attachments" :key="a.id" class="rounded bg-(--color-cork-surface) px-2 py-0.5 text-xs" data-testid="message-user-attachment">{{ a.name ?? "（画像）" }}</li>
      </ul>
    </div>
  </div>
</template>
