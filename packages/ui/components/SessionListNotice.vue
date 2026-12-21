<script setup lang="ts">
// The line under the header while the center could not read some of its session records: what happened and what to do; the center's own
// sentence (the file and why) opens under it. The same place and shape as the "center が古い" line. Shared by the PC board and the phone pages.
import { listNotice } from "../api/session-list-notice";
import type { SessionList } from "../types";

const props = defineProps<{ list: Pick<SessionList, "reachable" | "reason"> }>();
const notice = computed(() => listNotice(props.list));
</script>

<template>
  <div v-if="notice" class="border-cork-border text-cork-warning-text shrink-0 border-b px-3 py-1 text-xs" role="status" data-testid="session-list-notice">
    <p>{{ notice.text }}</p>
    <details class="text-cork-muted">
      <summary class="w-fit cursor-pointer pointer-coarse:py-2" data-testid="session-list-notice-more">詳しく</summary>
      <p class="break-words whitespace-pre-wrap" data-testid="session-list-notice-detail">{{ notice.detail }}</p>
    </details>
  </div>
</template>
