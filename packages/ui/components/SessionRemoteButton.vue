<script setup lang="ts">
import { useRemoteListPoll } from "../composables/remoteListPoll";

// The "remote" button of a session (opens the session's remote work) with its running count and dialog.
// Shared by the session bar (PC width) and the phone page's tool row.
defineOptions({ inheritAttrs: false });
const props = defineProps<{ name: string; size?: "xs" | "sm" }>();

const remoteOpen = ref(false);
// How many of the session's remote-caps are running (shown on the button). Uses the shared read (the dialog reads the same list);
// a failed read keeps the last list.
const poll = useRemoteListPoll();
const running = computed(() => (poll.list.value ?? []).filter((r) => r.session === props.name && r.state === "running").length);
watch(
  () => props.name,
  () => {
    remoteOpen.value = false;
    // A read started for the old session may finish late: drop it and read for the new session now.
    void poll.refresh();
  },
);
onBeforeUnmount(() => poll.release());
</script>

<template>
  <UButton
    v-bind="$attrs"
    :size="size ?? 'xs'"
    :variant="size === 'sm' ? 'ghost' : 'soft'"
    color="neutral"
    icon="i-lucide-server"
    :aria-label="running ? `remote（動いている ${running}）` : 'remote'"
    data-testid="session-remote-open"
    :data-running="running"
    @click="remoteOpen = true"
  >
    <span class="inline-flex items-center gap-1 leading-none">
      remote
      <UBadge v-if="running" color="primary" variant="solid" size="sm" class="-my-1" :label="String(running)" data-testid="session-remote-running" />
    </span>
  </UButton>
  <RemoteActivityDialog v-model:open="remoteOpen" :owner="name" />
</template>
