<script setup lang="ts">
import { editSchemaStep, schemaStepsOf, type SchemaStepEdit } from "../composables/schemaSteps";

const props = defineProps<{ modelValue: string; idPrefix: string }>();
// One event per change: the parent replaces its rows array on each event, and two events in one tick would make the second overwrite the first with stale rows.
const emit = defineEmits<{ change: [value: { schema?: string; problem: string | null }] }>();
const drafts = ref<string[]>([]);
const errors = ref<Record<number, string>>({});
const sourceError = ref<string | null>(null);
let emittedSource: string | undefined;
watch(() => props.modelValue, (source) => {
  if (source === emittedSource) { emittedSource = undefined; return; }
  emittedSource = undefined;
  const parsed = schemaStepsOf(source);
  drafts.value = parsed.steps;
  sourceError.value = parsed.error;
  errors.value = {};
  emit("change", { problem: null });
}, { immediate: true });
const problem = computed(() => Object.values(errors.value)[0] ?? null);
function apply(edit: SchemaStepEdit) {
  try {
    const next = editSchemaStep(props.modelValue, edit);
    if (edit.type === "replace") {
      delete errors.value[edit.index];
    } else {
      drafts.value = schemaStepsOf(next).steps;
      errors.value = {};
    }
    sourceError.value = null;
    emittedSource = next;
    emit("change", { schema: next, problem: problem.value });
  } catch (e) {
    if (edit.type === "replace") errors.value[edit.index] = String(e);
    else sourceError.value = String(e);
    emit("change", { problem: problem.value });
  }
}
function edit(index: number, text: string) {
  drafts.value[index] = text;
  apply({ type: "replace", index, text });
}
</script>

<template>
  <section class="flex flex-col gap-2" :data-testid="`${idPrefix}-steps`">
    <h4 class="text-sm font-medium">工程（artifacts）</h4>
    <p class="text-cork-muted text-xs">上から順に工程を編集する。各欄は1工程分の YAML。id・generates・template・instruction・requires など、任意の項目を保持する。変更は最後の「保存」で反映する。</p>
    <p v-if="sourceError" class="text-cork-muted text-xs" :data-testid="`${idPrefix}-steps-source-error`">工程表示に切り替えられない: {{ sourceError }}。下の schema YAML はそのまま編集・保存できる。</p>
    <div v-for="(text, index) in drafts" :key="index" class="border-cork-border flex flex-col gap-2 rounded border p-2" :data-testid="`${idPrefix}-step`">
      <div class="flex items-center gap-2">
        <span class="text-xs font-medium">工程 {{ index + 1 }}</span>
        <UButton size="xs" label="上へ" color="neutral" variant="ghost" :disabled="index === 0 || !!problem" :data-testid="`${idPrefix}-step-up`" @click="apply({ type: 'move', index, to: index - 1 })" />
        <UButton size="xs" label="下へ" color="neutral" variant="ghost" :disabled="index === drafts.length - 1 || !!problem" :data-testid="`${idPrefix}-step-down`" @click="apply({ type: 'move', index, to: index + 1 })" />
        <UButton size="xs" label="工程を削除" color="neutral" variant="ghost" class="ml-auto" :disabled="!!problem" :data-testid="`${idPrefix}-step-remove`" @click="apply({ type: 'remove', index })" />
      </div>
      <UTextarea :model-value="text" :rows="6" autoresize :maxrows="24" class="w-full font-mono text-xs" :aria-label="`工程 ${index + 1} の YAML`" :data-testid="`${idPrefix}-step-text`" @update:model-value="edit(index, String($event))" />
      <p v-if="errors[index]" class="text-cork-danger-text text-xs whitespace-pre-wrap" :data-testid="`${idPrefix}-step-error`">{{ errors[index] }}</p>
    </div>
    <UButton size="xs" label="工程を足す" icon="i-lucide-plus" color="neutral" variant="outline" class="self-start" :disabled="!!sourceError || !!problem" :data-testid="`${idPrefix}-step-add`" @click="apply({ type: 'add' })" />
  </section>
</template>
