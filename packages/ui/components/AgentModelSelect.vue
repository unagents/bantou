<script setup lang="ts">
// The default-model choice of an agent (a list only, no free input). Used by the add wizard and the change form.
import type { KindModels } from "../api/center";

const value = defineModel<string | null>({ required: true });
const props = defineProps<{
  /** The kind's list. null: the center cannot give lists (an older one). */
  kind: KindModels | null | undefined;
  /** The saved model of a row being changed: shown when it is not in the list or not decided. */
  current?: { id: string | null | undefined; usable: boolean | null | undefined } | null;
  testid: string;
}>();
const items = computed(() => (props.kind?.models ?? []).map((m) => ({ label: m.id === props.kind?.recommendedModelId ? `${m.label}（推奨）` : m.label, value: m.id })));
const notice = computed(() => {
  const c = props.current;
  if (!c || !props.kind?.catalogAvailable) return null;
  if (!c.id) return "既定のモデルが未定です。選び直してください";
  if (c.usable === false) return `今のモデル「${c.id}」は選べる一覧に無いです。選び直してください`;
  return null;
});
</script>

<template>
  <div class="flex flex-col gap-1" :data-testid="testid">
    <p v-if="kind === null" class="text-cork-muted text-xs" :data-testid="`${testid}-old`">center を更新すると選べます</p>
    <p v-else-if="!kind || !kind.catalogAvailable" class="text-cork-warning-text text-xs" :data-testid="`${testid}-unavailable`">
      選べません。{{ kind?.catalogReason ?? "モデルの一覧を用意できません" }}
    </p>
    <template v-else>
      <select
        :value="value ?? ''"
        class="border-cork-border bg-cork-surface text-cork-text min-h-11 w-full rounded border px-2 text-sm"
        :data-testid="`${testid}-select`"
        @change="value = ($event.target as HTMLSelectElement).value || null"
      >
        <option value="" disabled>選んでください</option>
        <option v-for="i in items" :key="i.value" :value="i.value">{{ i.label }}</option>
      </select>
      <p v-if="notice" class="text-cork-warning-text text-xs" :data-testid="`${testid}-notice`">{{ notice }}</p>
    </template>
  </div>
</template>
