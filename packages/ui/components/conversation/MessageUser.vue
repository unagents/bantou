<script setup lang="ts">
// 利用者の発言（設計 3.4.3）。待ちの印（queued）と送り手の印（from: desktop / web / peer）。添付は小さな写真で出す（押すと大きく。読めない時は file 名と「画像」の印）。
import { attachesFileObjects } from "../../api/attachment";
import ImageBig from "./ImageBig.vue";
import { attachmentImageUrl } from "../../composables/conversationAttachments";
import { isTempChatFrom, stripTempPrefix } from "../../composables/conversationAsk";
import type { UserMessageBody } from "../../types/conversation";

const props = defineProps<{ message: Pick<UserMessageBody, "text" | "from" | "queued" | "undelivered"> & { attachments?: UserMessageBody["attachments"] }; session?: string }>();
const fromTemp = computed(() => isTempChatFrom(props.message.from));
const fromLabel = computed(() => (fromTemp.value ? "一時チャットから" : (props.message.from.label ?? props.message.from.kind)));
const bodyText = computed(() => (fromTemp.value ? stripTempPrefix(props.message.text) : props.message.text));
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
        <span :class="fromTemp ? 'font-medium' : undefined" :data-from="message.from.kind" data-testid="message-user-from">{{ fromLabel }}</span>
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
      <div v-if="bodyText.trim() !== ''" class="whitespace-pre-wrap break-words">{{ bodyText }}</div>
      <div v-if="message.undelivered" class="mt-1 text-xs text-(--color-cork-muted)" data-testid="message-user-undelivered">再起動で届かなかった</div>
    </div>
    <ImageBig v-if="big" :url="big" testid="message-user-image-big" @close="big = null" />
  </div>
</template>
