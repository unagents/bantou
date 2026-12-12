<script setup lang="ts">
import { useRemoteListPoll } from "../composables/remoteListPoll";
import type { SessionChangesState } from "../composables/useSessionChanges";
import type { ContextUsage as Usage } from "../types";

// The bar above a session's terminal: name, context usage, marks, and the "remote" button that opens the session's remote work.
const props = defineProps<{
  name: string;
  contextUsage: Usage | null;
  unreachable?: boolean;
  reason?: string | null;
  instructions?: boolean;
  /** The session's changes. Set: a "Changes" button opens them in a dialog. Unset: no button (the phone has its own). */
  changes?: SessionChangesState;
}>();

const remoteOpen = ref(false);
const changesOpen = ref(false);
// How many of the session's remote-caps are running (shown on the button). Uses the shared read (the dialog reads the same list);
// a failed read keeps the last list.
const poll = useRemoteListPoll();
const running = computed(() => (poll.list.value ?? []).filter((r) => r.session === props.name && r.state === "running").length);
watch(
  () => props.name,
  () => {
    remoteOpen.value = false;
    changesOpen.value = false;
    // A read started for the old session may finish late: drop it and read for the new session now.
    void poll.refresh();
  },
);
onBeforeUnmount(() => poll.release());
</script>

<template>
  <div
    class="bg-cork-elevated border-cork-border flex shrink-0 items-center gap-2 border-b px-3 py-1.5"
    data-testid="session-bar"
    :data-session="name"
  >
    <UIcon name="i-lucide-terminal-square" class="text-cork-accent size-4 shrink-0" />
    <span class="font-display truncate text-sm font-semibold" data-testid="session-bar-name">{{ name }}</span>
    <UTooltip v-if="unreachable" :text="reason ?? 'center に問い合わせられなかった'">
      <UBadge color="warning" variant="subtle" label="つながらない" data-testid="session-unreachable" />
    </UTooltip>
    <UTooltip v-if="instructions" text="追加指示つきで起動した">
      <UIcon name="i-lucide-scroll-text" class="text-cork-muted size-3.5 shrink-0" data-testid="session-instructions-mark" data-scope="header" />
    </UTooltip>
    <ContextUsage :usage="contextUsage" class="ml-auto" data-scope="header" />
    <UButton
      :class="contextUsage ? '' : 'ml-auto'"
      size="xs"
      variant="soft"
      color="neutral"
      icon="i-lucide-server"
      :aria-label="running ? `remote（動いている ${running}）` : 'remote'"
      data-testid="session-remote-open"
      :data-running="running"
      @click="remoteOpen = true"
    >
      remote
      <UBadge v-if="running" color="primary" variant="solid" size="sm" :label="String(running)" data-testid="session-remote-running" />
    </UButton>
    <UButton
      v-if="changes"
      size="xs"
      variant="soft"
      color="neutral"
      icon="i-lucide-git-pull-request"
      aria-label="Changes"
      data-testid="session-changes-open"
      @click="changesOpen = true"
    >
      Changes
    </UButton>
    <SessionChangesDialog v-if="changes" v-model:open="changesOpen" :owner="name" :state="changes" />
    <RemoteActivityDialog v-model:open="remoteOpen" :owner="name" />
  </div>
</template>
