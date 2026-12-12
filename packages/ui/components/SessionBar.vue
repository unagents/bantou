<script setup lang="ts">
import { remoteList } from "../api";
import type { ContextUsage as Usage } from "../types";

// The bar above a session's terminal: name, context usage, marks, and the "remote" button that opens the session's remote work.
const props = defineProps<{
  name: string;
  contextUsage: Usage | null;
  unreachable?: boolean;
  reason?: string | null;
  instructions?: boolean;
}>();

const remoteOpen = ref(false);
// How many of the session's remote-caps are running (shown on the button). Read lightly; a failed read keeps the last count.
const running = ref(0);
const POLL_MS = 3000;
let reading = false;
async function readRunning() {
  if (reading) return;
  reading = true;
  const name = props.name;
  try {
    const all = await remoteList();
    if (name === props.name) running.value = all.filter((r) => r.session === name && r.state === "running").length;
  } catch {
    // keep the last count
  } finally {
    reading = false;
  }
}
watch(
  () => props.name,
  () => {
    running.value = 0;
    remoteOpen.value = false;
    void readRunning();
  },
);
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void readRunning();
  timer = setInterval(() => void readRunning(), POLL_MS);
});
onBeforeUnmount(() => clearInterval(timer));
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
    <RemoteActivityDialog v-model:open="remoteOpen" :owner="name" />
  </div>
</template>
