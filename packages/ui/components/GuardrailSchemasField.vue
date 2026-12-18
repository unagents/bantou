<script setup lang="ts">
import type { GuardrailRow, GuardrailTemplate } from "../composables/guardrailSchemas";

// The guardrail settings: openspec's schema definitions (center-wide). Rows of name + schema text (YAML, pasted as it is) +
// template files (path + content); a saved row's name is fixed, a new row's name is typed. Checks and the update body: composables/guardrailSchemas.ts.
const rows = defineModel<GuardrailRow[]>({ required: true });
const props = defineProps<{ idPrefix: string }>();
const selectedIndex = ref(0);
watch(() => rows.value.length, (length) => {
  selectedIndex.value = Math.max(0, Math.min(selectedIndex.value, length - 1));
});

function add() {
  rows.value = [...rows.value, { name: "", schema: "", templates: [], saved: false }];
  selectedIndex.value = rows.value.length - 1;
}
function remove(i: number) {
  rows.value = rows.value.filter((_, k) => k !== i);
  if (i < selectedIndex.value) selectedIndex.value--;
  selectedIndex.value = Math.max(0, Math.min(selectedIndex.value, rows.value.length - 1));
}
function patch(i: number, p: Partial<GuardrailRow>) {
  rows.value = rows.value.map((r, k) => (k === i ? { ...r, ...p } : r));
}
function addTemplate(i: number) {
  patch(i, { templates: [...rows.value[i]!.templates, { path: "", body: "" }] });
}
function removeTemplate(i: number, j: number) {
  patch(i, { templates: rows.value[i]!.templates.filter((_, k) => k !== j) });
}
function patchTemplate(i: number, j: number, p: Partial<GuardrailTemplate>) {
  patch(i, { templates: rows.value[i]!.templates.map((t, k) => (k === j ? { ...t, ...p } : t)) });
}
</script>

<template>
  <section class="flex flex-col gap-2" :data-testid="`${props.idPrefix}-section`">
    <h3 class="text-sm font-semibold">schema 定義</h3>
    <p class="text-cork-muted text-xs">
      schema を一覧から選んで編集する。工程（artifacts）と YAML、template を編集できる。保存した名前は変更できない。変更は最後の「保存」で center に反映する。
    </p>
    <p v-if="!rows.length" class="text-cork-muted text-xs" :data-testid="`${props.idPrefix}-empty`">schema 定義は無い</p>
    <div class="flex flex-col gap-3 sm:flex-row">
      <nav class="flex shrink-0 flex-col gap-1 sm:w-44" aria-label="schema 一覧" :data-testid="`${props.idPrefix}-list`">
        <UButton
          v-for="(r, i) in rows" :key="i"
          :label="r.name || '（新しい schema）'"
          :variant="selectedIndex === i ? 'soft' : 'ghost'"
          :aria-current="selectedIndex === i ? 'true' : undefined"
          color="neutral" class="justify-start break-all"
          :data-testid="`${props.idPrefix}-select`"
          @click="selectedIndex = i"
        />
        <UButton size="xs" label="schema を足す" icon="i-lucide-plus" color="neutral" variant="outline" :data-testid="`${props.idPrefix}-add`" @click="add" />
      </nav>
      <div class="min-w-0 flex-1">
    <div v-for="(r, i) in rows" v-show="selectedIndex === i" :key="i" class="border-cork-border flex flex-col gap-2 rounded border p-2" :data-testid="`${props.idPrefix}-row`">
      <div class="flex items-center gap-2">
        <UInput
          :model-value="r.name"
          :disabled="r.saved"
          placeholder="schema-name"
          size="xs"
          class="w-64 font-mono"
          :data-testid="`${props.idPrefix}-name`"
          @update:model-value="patch(i, { name: String($event) })"
        />
        <UButton
          class="ml-auto"
          size="xs"
          variant="ghost"
          color="neutral"
          icon="i-lucide-trash-2"
          label="削除"
          :data-testid="`${props.idPrefix}-remove`"
          @click="remove(i)"
        />
      </div>
      <SchemaStepsField :model-value="r.schema" :id-prefix="`${props.idPrefix}-${i}`" @change="patch(i, { ...($event.schema === undefined ? {} : { schema: $event.schema }), stepsError: $event.problem ?? undefined })" />
      <h4 class="text-sm font-medium">schema YAML（全体）</h4>
      <UTextarea
        :model-value="r.schema"
        :rows="6"
        autoresize
        :maxrows="24"
        class="w-full font-mono text-xs"
        placeholder="schema.yaml の中身（YAML）"
        :data-testid="`${props.idPrefix}-text`"
        @update:model-value="patch(i, { schema: String($event) })"
      />
      <div v-for="(t, j) in r.templates" :key="j" class="border-cork-border flex flex-col gap-1 rounded border p-2" :data-testid="`${props.idPrefix}-template`">
        <div class="flex items-center gap-2">
          <UInput
            :model-value="t.path"
            placeholder="templates/ からの相対 path（例 spec.md）"
            size="xs"
            class="w-64 font-mono"
            :data-testid="`${props.idPrefix}-template-path`"
            @update:model-value="patchTemplate(i, j, { path: String($event) })"
          />
          <UButton
            class="ml-auto"
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-lucide-trash-2"
            label="template を削除"
            :data-testid="`${props.idPrefix}-template-remove`"
            @click="removeTemplate(i, j)"
          />
        </div>
        <UTextarea
          :model-value="t.body"
          :rows="4"
          autoresize
          :maxrows="24"
          class="w-full font-mono text-xs"
          placeholder="template の中身"
          :data-testid="`${props.idPrefix}-template-body`"
          @update:model-value="patchTemplate(i, j, { body: String($event) })"
        />
      </div>
      <div>
        <UButton size="xs" label="template を足す" icon="i-lucide-plus" color="neutral" variant="outline" :data-testid="`${props.idPrefix}-template-add`" @click="addTemplate(i)" />
      </div>
    </div>
      </div>
    </div>
  </section>
</template>
