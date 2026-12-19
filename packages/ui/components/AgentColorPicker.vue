<script setup lang="ts">
// 0.1.112: the colour of an agent, chosen from the eight (the icon of its sessions takes it). A radio group; every choice is a 44px button
// that says its colour in words (aria-label / title) as well as by colour, and the chosen one carries a check.
import { AGENT_COLORS } from "../composables/agentView";

const model = defineModel<string>({ required: true });
defineProps<{ testid?: string }>();
</script>

<template>
  <div class="flex flex-wrap gap-1" role="radiogroup" aria-label="色" :data-testid="testid ?? 'agent-color-picker'">
    <button
      v-for="c in AGENT_COLORS"
      :key="c.name"
      type="button"
      role="radio"
      :aria-checked="model === c.name"
      :aria-label="c.label"
      :title="c.label"
      class="flex size-11 items-center justify-center rounded border-2"
      :class="model === c.name ? 'border-cork-text' : 'border-transparent'"
      :data-testid="`agent-color-${c.name}`"
      :data-color="c.name"
      @click="model = c.name"
    >
      <span class="flex size-7 items-center justify-center rounded-full" :style="{ backgroundColor: c.hex }">
        <UIcon v-if="model === c.name" name="i-lucide-check" class="size-4 text-black" aria-hidden="true" />
      </span>
    </button>
  </div>
</template>
