<script setup lang="ts">
import { requiresOf, requiresText, type SchemaStep } from "../composables/guardrailSchemaSteps";

// One step (an item of `artifacts:`) of an OpenSpec schema: each key as a field. Emits a patch; the parent writes it into the YAML.
const props = defineProps<{ step: SchemaStep; index: number; count: number; idPrefix: string }>();
const emit = defineEmits<{ patch: [p: Partial<SchemaStep>]; move: [d: -1 | 1]; remove: [] }>();
const keys = ["id", "generates", "description", "template"] as const;
</script>

<template>
  <div class="border-cork-border flex flex-col gap-1 rounded border p-2" :data-testid="`${props.idPrefix}-step`">
    <div class="flex items-center gap-2">
      <span class="text-cork-muted font-mono text-xs">{{ props.index + 1 }}.</span>
      <span class="font-mono text-sm">{{ props.step.id || "（id なし）" }}</span>
      <UButton class="ml-auto" size="xs" variant="ghost" color="neutral" icon="i-lucide-arrow-up" :disabled="props.index === 0" aria-label="上へ" :data-testid="`${props.idPrefix}-step-up`" @click="emit('move', -1)" />
      <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-arrow-down" :disabled="props.index === props.count - 1" aria-label="下へ" :data-testid="`${props.idPrefix}-step-down`" @click="emit('move', 1)" />
      <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-trash-2" label="step を削除" :data-testid="`${props.idPrefix}-step-remove`" @click="emit('remove')" />
    </div>
    <div v-for="k in keys" :key="k" class="flex items-center gap-2">
      <span class="w-24 font-mono text-xs">{{ k }}</span>
      <UInput
        :model-value="props.step[k]"
        size="xs"
        class="flex-1 font-mono"
        :data-testid="`${props.idPrefix}-step-${k}`"
        @change="emit('patch', { [k]: String(($event.target as HTMLInputElement).value) })"
      />
    </div>
    <div class="flex items-center gap-2">
      <span class="w-24 font-mono text-xs">requires</span>
      <UInput
        :model-value="requiresText(props.step.requires)"
        size="xs"
        class="flex-1 font-mono"
        placeholder="step の id を , で区切る"
        :data-testid="`${props.idPrefix}-step-requires`"
        @change="emit('patch', { requires: requiresOf(String(($event.target as HTMLInputElement).value)) })"
      />
    </div>
    <span class="font-mono text-xs">instruction</span>
    <UTextarea
      :model-value="props.step.instruction"
      :rows="3"
      autoresize
      :maxrows="16"
      class="w-full font-mono text-xs"
      :data-testid="`${props.idPrefix}-step-instruction`"
      @change="emit('patch', { instruction: String(($event.target as HTMLTextAreaElement).value) })"
    />
  </div>
</template>
