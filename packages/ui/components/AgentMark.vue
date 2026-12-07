<script setup lang="ts">
// The agent of a session, as a small badge with its name (text, not colour). Shown for the agents besides claude only.
defineProps<{ text: string; tip: string }>();
</script>

<template>
  <span
    class="border-cork-border text-cork-muted shrink-0 rounded border px-1 text-[11px] leading-4"
    :title="tip"
    role="img"
    :aria-label="tip"
    data-testid="agent-mark"
    :data-agent="text"
  >{{ text }}</span>
</template>
