<script setup lang="ts">
// The agent of a session, as a small badge with its name (text, not colour). Shown for the agents besides claude only.
defineProps<{ text: string; tip: string; shrinkable?: boolean }>();
</script>

<template>
  <span
    :class="['border-cork-border text-cork-muted rounded border px-1 text-[11px] leading-4 whitespace-nowrap', shrinkable ? 'min-w-0 truncate' : 'shrink-0']"
    :title="tip"
    role="img"
    :aria-label="tip"
    data-testid="agent-mark"
    :data-agent="text"
  >{{ text }}</span>
</template>
