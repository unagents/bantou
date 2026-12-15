<script setup lang="ts">
// 利用者の発言（設計 3.4.3）。待ちの印（queued）と送り手の印（from: desktop / web / peer）。添付は小さな写真で出す（押すと大きく。読めない時は file 名と「画像」の印）。
import { attachesFileObjects } from "../../api/attachment";
import { attachmentImageUrl } from "../../composables/conversationAttachments";
import type { UserMessageBody } from "../../types/conversation";

const props = defineProps<{ message: Pick<UserMessageBody, "text" | "from" | "queued"> & { attachments?: UserMessageBody["attachments"] }; session?: string }>();
const fromLabel = computed(() => props.message.from.label ?? props.message.from.kind);
const web = attachesFileObjects();
const items = computed(() =>
  (props.message.attachments ?? []).map((a) => ({ id: a.id, label: a.name ?? a.id, url: props.session ? attachmentImageUrl(props.session, a, web) : null })),
);
const broken = ref(new Set<string>());
const big = ref<string | null>(null);
const failed = (id: string) => broken.value.has(id);
const markBroken = (id: string) => (broken.value = new Set(broken.value).add(id));
</script>

<template>
  <div class="flex justify-end" data-testid="message-user">
    <div class="max-w-[85%] min-w-0 rounded-lg bg-(--color-cork-elevated) px-3 py-2 text-sm">
      <div class="mb-1 flex items-center gap-2 text-xs text-(--color-cork-muted)">
        <span data-testid="message-user-from">{{ fromLabel }}</span>
        <UBadge v-if="message.queued" size="sm" variant="subtle" color="neutral" data-testid="message-user-queued">待ち</UBadge>
      </div>
      <div v-if="items.length > 0" class="mb-1 flex flex-wrap gap-1" data-testid="message-user-attachments">
        <template v-for="it in items" :key="it.id">
          <button
            v-if="it.url && !failed(it.id)"
            type="button"
            class="block max-w-full overflow-hidden rounded"
            :aria-label="`${it.label} を大きく見る`"
            data-testid="message-user-image"
            @click="big = it.url"
          >
            <img :src="it.url" :alt="it.label" loading="lazy" width="96" height="96" class="block h-24 w-24 max-w-full object-cover" @error="markBroken(it.id)" />
          </button>
          <span v-else class="inline-flex max-w-full items-center gap-1 rounded border border-(--color-cork-border,currentColor) px-2 py-1 text-xs" data-testid="message-user-image-missing">
            <span aria-hidden="true">🖼</span><span>画像</span><span class="truncate [overflow-wrap:anywhere]">{{ it.label }}</span>
          </span>
        </template>
      </div>
      <div v-if="message.text.trim() !== ''" class="whitespace-pre-wrap break-words">{{ message.text }}</div>
    </div>
    <Teleport to="body">
      <div v-if="big" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-2" data-testid="message-user-image-big" @click="big = null">
        <img :src="big" alt="" class="max-h-full max-w-full object-contain" />
      </div>
    </Teleport>
  </div>
</template>
