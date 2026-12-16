<script setup lang="ts">
// W33: the agent and the model of a session, small (an icon + "Claude · 既定"). A long model name is cut; the full text is the title.
// W39: when the header is narrow the model name goes first, then the agent name is cut too (the title keeps the full text).
// The agent's own pick (claude ⇄ codex) is a later step: this only shows what the session uses.
import { computed } from "vue";
import { agentDisplayName, modelLabel, sessionModelTip } from "../composables/agentView";
import type { Session } from "../types";

const props = defineProps<{ session: Pick<Session, "agent" | "capabilities" | "model" | "effectiveModel"> & { agentId?: string | null; agentName?: string | null }; short?: boolean }>();
const tip = computed(() => sessionModelTip(props.session));
</script>

<template>
  <span
    class="border-cork-border text-cork-muted inline-flex max-w-48 min-w-0 items-center gap-1 rounded border px-1 text-[11px] leading-4 whitespace-nowrap"
    :title="tip"
    :aria-label="tip"
    role="img"
    data-testid="session-model-mark"
    :data-agent="session.agent ?? 'claude'"
    :data-model="session.model ?? ''"
  >
    <UIcon name="i-lucide-cpu" class="size-3 shrink-0" aria-hidden="true" />
    <span class="min-w-0 truncate" data-testid="session-model-agent">{{ agentDisplayName(session) }}</span>
    <template v-if="session.model !== undefined">
      <span aria-hidden="true">·</span>
      <span class="min-w-0 shrink-[1000] truncate" data-testid="session-model-name">{{ modelLabel(session.model, short ? null : session.effectiveModel) }}</span>
    </template>
  </span>
</template>
