<script setup lang="ts">
import type { ContextUsage as Usage, Session } from "../types";

// The bar above a session's terminal: name, context usage, marks, and the "remote" button that opens the session's remote work.
const props = defineProps<{
  name: string;
  contextUsage: Usage | null;
  unreachable?: boolean;
  reason?: string | null;
  instructions?: boolean;
  /** Phone page: the remote button lives in the tool row, and the context usage is in the status bar under the tabs. */
  phone?: boolean;
  /** W33: the session's agent and model (shown as a small mark; absent: not shown). */
  modelMark?: (Pick<Session, "agent" | "capabilities" | "model" | "effectiveModel"> & { agentName?: string }) | null;
}>();
</script>

<template>
  <div
    class="border-cork-border flex shrink-0 items-center gap-2 px-3 py-1.5"
    :class="phone ? 'min-w-0 overflow-hidden bg-transparent !border-b-0' : 'bg-cork-elevated border-b'"
    data-testid="session-bar"
    :data-session="name"
  >
    <UIcon name="i-lucide-terminal-square" class="text-cork-accent size-4 shrink-0" />
    <span class="font-display min-w-0 truncate text-sm font-semibold" :class="phone ? 'max-w-[calc(100%-1.5rem)] shrink-0' : ''" data-testid="session-bar-name">{{ name }}</span>
    <UTooltip v-if="unreachable" :text="reason ?? 'center に問い合わせられなかった'">
      <UBadge color="warning" variant="subtle" label="つながらない" data-testid="session-unreachable" />
    </UTooltip>
    <UTooltip v-if="instructions" text="追加指示つきで起動した">
      <UIcon name="i-lucide-scroll-text" class="text-cork-muted size-3.5 shrink-0" data-testid="session-instructions-mark" data-scope="header" />
    </UTooltip>
    <!-- W39: 幅が足りない時は印の側を先に縮める（shrink を重くする）。最小は icon の幅（全文は title） -->
    <!-- Phone: the short mark only; it hides whole (wraps out of the clipped box) before the name loses a pixel. -->
    <div v-if="modelMark && phone" class="flex h-5 min-w-0 shrink-[1000] flex-wrap overflow-hidden" data-testid="session-model-mark-box">
      <span class="w-0" aria-hidden="true" />
      <SessionModelMark class="shrink-0" :session="modelMark" short />
    </div>
    <SessionModelMark v-else-if="modelMark" class="min-w-7 shrink-[1000]" :session="modelMark" />
    <!-- Phone: the ctx bar lives in the conversation's status bar (StatusBar phone); here only back / name / model mark. -->
    <ContextUsage v-if="!phone" :usage="contextUsage" class="ml-auto" data-scope="header" />
    <SessionRemoteButton v-if="!phone" :class="contextUsage ? '' : 'ml-auto'" :name="name" />
  </div>
</template>
