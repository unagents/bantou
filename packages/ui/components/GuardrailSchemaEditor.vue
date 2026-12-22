<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { GuardrailRow, GuardrailTemplate } from "../composables/guardrailSchemas";
import { importSchemaFile, unregisteredTemplates } from "../composables/guardrailSchemaImport";
import {
  addStep,
  moveStep,
  readSchemaSteps,
  removeStep,
  requiresOf,
  requiresText,
  schemaNameError,
  stepProblems,
  templatePathErrors,
  updateApply,
  updateStep,
  type SchemaApply,
  type SchemaStep,
} from "../composables/guardrailSchemaSteps";

// The guardrail schemas (OpenSpec) by name: open one from the list and edit its steps (items of `artifacts:`) one by one, or its YAML as text.
// Same v-model as the center's other guardrail settings (GuardrailRow[]): nothing is saved here; the parent saves. Only artifacts / apply are written back into
// the YAML (comments, key order and the other keys stay). Steps logic: composables/guardrailSchemaSteps.ts.
const rows = defineModel<GuardrailRow[]>({ required: true });
const props = defineProps<{ idPrefix: string }>();

/** The open schema, by name (names are unique and not edited): a row replaced by the parent (a save that stopped half way, a
 * read again) keeps the same schema open. */
const open = ref<string | null>(null);
const openIndex = computed(() => (open.value === null ? -1 : rows.value.findIndex((r) => r.name === open.value)));
const textMode = ref(false);
const newName = ref("");
// Adding from a local schema.yml / schema.yaml (composables/guardrailSchemaImport.ts): the browser's file dialog, so desktop and web are the same.
const fileInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);
/** Why the last picked file was not added (kept until the next pick that is read). */
const importError = ref<string | null>(null);
/** Names added from a file while this editor is shown: the note about templates not registered is for these. */
const imported = ref<string[]>([]);
/** Only the last pick is used: a read that ends after a newer pick started adds nothing. */
let importSeq = 0;
// the editor went away (the dialog closed) while a file was being read: that read adds nothing
onBeforeUnmount(() => {
  importSeq++;
});
/** Why the last operation on the steps was not done (shown, the text left as it was). */
const opError = ref<string | null>(null);
/** Stable keys of the shown steps, given when a schema is opened and moved with its step. */
const stepKeys = ref<number[]>([]);
let nextKey = 0;
const freshKeys = (n: number) => Array.from({ length: n }, () => nextKey++);

const row = computed(() => (openIndex.value < 0 ? undefined : rows.value[openIndex.value]));
const read = computed(() => (row.value ? readSchemaSteps(row.value.schema) : undefined));
const problems = computed(() => (read.value?.ok ? stepProblems(read.value.steps, read.value.apply) : []));
const showText = computed(() => textMode.value || (read.value !== undefined && !read.value.ok));
const apply = computed<SchemaApply>(() => (read.value?.ok && read.value.apply) || { requires: [], tracks: "", instruction: "" });
const templateErrors = computed(() => (row.value ? templatePathErrors(row.value.name, row.value.templates) : []));
const stepCount = computed(() => (read.value?.ok ? read.value.steps.length : 0));
// another schema opened: back to the steps view, new keys, no old error
watch(open, () => {
  textMode.value = false;
  opError.value = null;
  stepKeys.value = freshKeys(stepCount.value);
});
// the count changed some other way (the YAML text edited): keys made again
watch(stepCount, (n) => {
  if (stepKeys.value.length !== n) stepKeys.value = freshKeys(n);
});
const newNameError = computed(() =>
  newName.value === "" ? null : schemaNameError(newName.value, rows.value.map((r) => r.name)),
);

function patch(i: number, p: Partial<GuardrailRow>) {
  rows.value = rows.value.map((r, k) => (k === i ? { ...r, ...p } : r));
}
function setSchema(f: (text: string) => string, keys?: (k: number[]) => number[]): boolean {
  const i = openIndex.value;
  if (i < 0 || !rows.value[i]) return false;
  let next: string;
  try {
    next = f(rows.value[i].schema);
  } catch (e) {
    opError.value = `直せなかった: ${e instanceof Error ? e.message : String(e)}（YAML の欄で直す）`;
    return false;
  }
  opError.value = null;
  if (keys) stepKeys.value = keys([...stepKeys.value]);
  patch(i, { schema: next });
  return true;
}
function moveAt(j: number, d: -1 | 1) {
  setSchema(
    (t) => moveStep(t, j, d),
    (k) => {
      if (k[j + d] !== undefined) [k[j], k[j + d]] = [k[j + d]!, k[j]!];
      return k;
    },
  );
}
const removeAt = (j: number) => setSchema((t) => removeStep(t, j), (k) => k.filter((_, x) => x !== j));
const addAt = () => setSchema((t) => addStep(t), (k) => [...k, nextKey++]);
function addSchema() {
  if (newName.value === "" || newNameError.value) return;
  rows.value = [...rows.value, { name: newName.value, schema: "", templates: [], saved: false }];
  open.value = newName.value;
  newName.value = "";
}
function removeSchema(i: number) {
  const name = rows.value[i]?.name;
  if (open.value === name) open.value = null;
  imported.value = imported.value.filter((n) => n !== name);
  rows.value = rows.value.filter((_, k) => k !== i);
}
/** A file was picked (a cancelled dialog gives no file: nothing changes). The file's text is neither shown as HTML nor logged. */
async function onImportPick(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  // the same file can be picked again (change fires only when the value differs)
  input.value = "";
  const file = files[0];
  if (!file) return;
  const seq = ++importSeq;
  importing.value = true;
  let bytes: Uint8Array | null = null;
  if (files.length === 1) {
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      bytes = null;
    }
  }
  if (seq !== importSeq) return;
  importing.value = false;
  if (files.length !== 1) {
    importError.value = "追加しなかった: ファイルは 1 つだけ選ぶ";
    return;
  }
  if (!bytes) {
    importError.value = "追加しなかった: ファイルを読めなかった";
    return;
  }
  // the names are read now, after the wait: a row added meanwhile counts
  const r = importSchemaFile(file.name, bytes, rows.value.map((x) => x.name));
  if (!r.ok) {
    importError.value = r.error;
    return;
  }
  importError.value = null;
  rows.value = [...rows.value, r.row];
  imported.value = [...imported.value.filter((n) => n !== r.row.name), r.row.name];
  open.value = r.row.name;
}
const missingTemplates = computed(() => (row.value && imported.value.includes(row.value.name) ? unregisteredTemplates(row.value.schema, row.value.templates) : []));
const patchStep = (j: number, p: Partial<SchemaStep>) => setSchema((t) => updateStep(t, j, p));
const patchApply = (p: Partial<SchemaApply>) => setSchema((t) => updateApply(t, p));
function addTemplate() {
  if (row.value) patch(openIndex.value, { templates: [...row.value!.templates, { path: "", body: "" }] });
}
function removeTemplate(j: number) {
  if (row.value) patch(openIndex.value, { templates: row.value!.templates.filter((_, k) => k !== j) });
}
function patchTemplate(j: number, p: Partial<GuardrailTemplate>) {
  if (row.value) patch(openIndex.value, { templates: row.value!.templates.map((t, k) => (k === j ? { ...t, ...p } : t)) });
}
</script>

<template>
  <section class="flex flex-col gap-2" :data-testid="`${props.idPrefix}-section`">
    <h3 class="text-sm font-semibold">guardrail の schema 定義</h3>
    <p class="text-cork-muted text-xs">
      openspec の schema（名前 → schema.yaml と templates）。名前を押すと開き、steps（artifacts の項目）を 1 つずつ足す・消す・直す・動かす。apply は最後の段で、消せない。steps 以外の YAML はそのまま残す。名前は英数字で始まり、英数字と . _ - のみで、保存した名前は変えられない。保存で center に反映する
    </p>
    <p v-if="!rows.length" class="text-cork-muted text-xs" :data-testid="`${props.idPrefix}-empty`">schema 定義は無い</p>
    <ul class="flex flex-wrap gap-1">
      <li v-for="(r, i) in rows" :key="r.name + i" class="flex items-center gap-1" :data-testid="`${props.idPrefix}-row`">
        <UButton
          size="xs"
          :variant="open === r.name ? 'solid' : 'outline'"
          color="neutral"
          class="font-mono"
          :label="r.name"
          :data-testid="`${props.idPrefix}-open`"
          @click="open = open === r.name ? null : r.name"
        />
        <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-trash-2" :aria-label="`${r.name} を削除`" :data-testid="`${props.idPrefix}-remove`" @click="removeSchema(i)" />
      </li>
    </ul>
    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="newName" placeholder="schema-name" size="xs" class="w-64 font-mono" :data-testid="`${props.idPrefix}-name`" @keydown.enter="addSchema" />
      <UButton size="xs" label="schema を足す" icon="i-lucide-plus" color="neutral" variant="outline" :disabled="newName === '' || !!newNameError" :data-testid="`${props.idPrefix}-add`" @click="addSchema" />
      <UButton
        size="xs"
        label="YAMLから追加"
        icon="i-lucide-file-up"
        color="neutral"
        variant="outline"
        :loading="importing"
        :disabled="importing"
        :data-testid="`${props.idPrefix}-import`"
        @click="fileInput?.click()"
      />
      <input
        ref="fileInput"
        type="file"
        accept=".yml,.yaml,application/yaml,application/x-yaml,text/yaml,text/x-yaml"
        class="hidden"
        tabindex="-1"
        aria-hidden="true"
        :data-testid="`${props.idPrefix}-import-file`"
        @change="onImportPick"
      />
      <span v-if="newNameError" class="text-xs text-red-500" :data-testid="`${props.idPrefix}-name-error`">{{ newNameError }}</span>
    </div>
    <p v-if="importError" role="alert" class="text-xs text-red-500" :data-testid="`${props.idPrefix}-import-error`">{{ importError }}</p>

    <div v-if="row" class="border-cork-border flex flex-col gap-2 rounded border p-2" :data-testid="`${props.idPrefix}-editor`">
      <div class="flex items-center gap-2">
        <span class="font-mono text-sm font-semibold">{{ row.name }}</span>
        <UButton
          class="ml-auto"
          size="xs"
          variant="outline"
          color="neutral"
          :label="showText ? 'steps で直す' : 'YAML を直に直す'"
          :disabled="read !== undefined && !read.ok"
          :data-testid="`${props.idPrefix}-mode`"
          @click="textMode = !textMode"
        />
      </div>
      <p v-if="read && !read.ok" class="text-xs text-red-500" :data-testid="`${props.idPrefix}-yaml-error`">{{ read.error }}（YAML の欄で直す）</p>
      <p v-if="opError" class="text-xs text-red-500" :data-testid="`${props.idPrefix}-op-error`">{{ opError }}</p>

      <UTextarea
        v-if="showText"
        :model-value="row.schema"
        :rows="8"
        autoresize
        :maxrows="32"
        class="w-full font-mono text-xs"
        placeholder="schema.yaml の中身（YAML）"
        :data-testid="`${props.idPrefix}-text`"
        @update:model-value="patch(openIndex, { schema: String($event) })"
      />
      <template v-else-if="read && read.ok">
        <ul v-if="problems.length" class="text-xs text-amber-600" :data-testid="`${props.idPrefix}-problems`">
          <li v-for="p in problems" :key="p">{{ p }}</li>
        </ul>
        <GuardrailSchemaStepFields
          v-for="(s, j) in read.steps"
          :key="stepKeys[j] ?? `i${j}`"
          :step="s"
          :index="j"
          :count="read.steps.length"
          :id-prefix="props.idPrefix"
          @patch="patchStep(j, $event)"
          @move="moveAt(j, $event)"
          @remove="removeAt(j)"
        />
        <div>
          <UButton size="xs" label="step を足す" icon="i-lucide-plus" color="neutral" variant="outline" :data-testid="`${props.idPrefix}-step-add`" @click="addAt" />
        </div>
        <div class="border-cork-border flex flex-col gap-1 rounded border border-dashed p-2" :data-testid="`${props.idPrefix}-apply`">
          <span class="font-mono text-sm">apply（最後の段）</span>
          <div class="flex items-center gap-2">
            <span class="w-24 font-mono text-xs">requires</span>
            <UInput
              :model-value="requiresText(apply.requires)"
              size="xs"
              class="flex-1 font-mono"
              :data-testid="`${props.idPrefix}-apply-requires`"
              @change="patchApply({ requires: requiresOf(String(($event.target as HTMLInputElement).value)) })"
            />
          </div>
          <div class="flex items-center gap-2">
            <span class="w-24 font-mono text-xs">tracks</span>
            <UInput
              :model-value="apply.tracks"
              size="xs"
              class="flex-1 font-mono"
              :data-testid="`${props.idPrefix}-apply-tracks`"
              @change="patchApply({ tracks: String(($event.target as HTMLInputElement).value) })"
            />
          </div>
          <span class="font-mono text-xs">instruction</span>
          <UTextarea
            :model-value="apply.instruction"
            :rows="3"
            autoresize
            :maxrows="16"
            class="w-full font-mono text-xs"
            :data-testid="`${props.idPrefix}-apply-instruction`"
            @change="patchApply({ instruction: String(($event.target as HTMLTextAreaElement).value) })"
          />
        </div>
      </template>

      <p v-if="missingTemplates.length" class="text-xs text-amber-600" :data-testid="`${props.idPrefix}-template-note`">
        テンプレートは別途登録してください（steps が指す未登録の template: {{ missingTemplates.join(", ") }}。ファイルからは読み込まない）
      </p>
      <div v-for="(t, j) in row.templates" :key="j" class="border-cork-border flex flex-col gap-1 rounded border p-2" :data-testid="`${props.idPrefix}-template`">
        <div class="flex items-center gap-2">
          <UInput
            :model-value="t.path"
            placeholder="templates/ からの相対 path（例 spec.md）"
            size="xs"
            class="w-64 font-mono"
            :data-testid="`${props.idPrefix}-template-path`"
            @update:model-value="patchTemplate(j, { path: String($event) })"
          />
          <UButton class="ml-auto" size="xs" variant="ghost" color="neutral" icon="i-lucide-trash-2" label="template を削除" :data-testid="`${props.idPrefix}-template-remove`" @click="removeTemplate(j)" />
        </div>
        <UTextarea
          :model-value="t.body"
          :rows="4"
          autoresize
          :maxrows="24"
          class="w-full font-mono text-xs"
          placeholder="template の中身"
          :data-testid="`${props.idPrefix}-template-body`"
          @update:model-value="patchTemplate(j, { body: String($event) })"
        />
        <p v-if="templateErrors[j]" class="text-xs text-red-500" :data-testid="`${props.idPrefix}-template-error`">{{ templateErrors[j] }}</p>
      </div>
      <div>
        <UButton size="xs" label="template を足す" icon="i-lucide-plus" color="neutral" variant="outline" :data-testid="`${props.idPrefix}-template-add`" @click="addTemplate" />
      </div>
    </div>
  </section>
</template>
