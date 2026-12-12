<script setup lang="ts">
// Phone screen, level 2: one session's terminal (design 7.1). The shared TerminalView as it is: the special-key row, the
// input box and the width handling come with 6a / 6b.
// At PC width the URL opens the main screen with this session picked.
import { useMediaQuery } from "@vueuse/core";
const wide = useMediaQuery("(min-width: 1024px)");
const route = useRoute();
const name = computed(() => String(route.params.name ?? ""));
// The center's list (kept in step by the shared refresh) says whether input is held right after the session was woken.
useSessionRefresh();
const { centerList } = useBoard();
const row = computed(() => centerList.value.sessions.find((x) => x.name === name.value));
const inputLocked = computed(() => row.value?.inputLocked === true);
const startupWait = computed(() => startupWaiting(row.value));
const unusable = computed(() => agentUnusable(row.value));
const agentText = computed(() => agentMarkText(row.value));
const tip = computed(() => (row.value ? agentTip(row.value) : ""));
</script>

<template>
  <WebBoard v-if="wide" :select="name" />
  <div v-else class="bg-default text-default flex h-dvh flex-col overflow-hidden">
    <WebHeader :title="name" back="/" />
    <SessionBar
      :name="name"
      :context-usage="row?.contextUsage ?? null"
      :unreachable="!centerList.reachable"
      :reason="centerList.reason"
      :instructions="row?.instructions ?? false"
    />
    <main class="min-h-0 flex-1" data-testid="terminal-page">
      <div v-if="unusable" class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm" role="status" data-testid="session-unusable">
        <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
        <p class="font-semibold">このセッションは開けません（{{ agentText }}）</p>
        <p class="whitespace-pre-wrap" data-testid="session-unusable-reason">{{ unusable }}</p>
      </div>
      <TerminalView v-else :key="name" :session="name" :input-locked="inputLocked" :startup-waiting="startupWait" :agent-text="agentText" :agent-tip="tip" />
    </main>
  </div>
</template>
