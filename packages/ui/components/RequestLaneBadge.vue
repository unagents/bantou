<script setup lang="ts">
import { statusClassOf } from "../api/status-class";

// The lane of a request: OpenSpec MCP's `list` status word as it is, in the colours of the changes list's tile.
defineProps<{ lane: string }>();
</script>

<template>
  <span
    class="inline-block rounded border px-2 py-px text-center text-[11px] leading-4"
    :class="statusClassOf(lane)"
    data-testid="lane-badge"
    :data-lane="lane"
  >{{ lane }}</span>
</template>
