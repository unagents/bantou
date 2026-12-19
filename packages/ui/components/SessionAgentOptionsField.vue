<script setup lang="ts">
// The per-agent setting items of a session other than the model (the center's `agents.options`). No agent kind has such an item now (JAI has the model only), so this draws nothing.
// Each item is saved on its own (`setSessionAgentOption`) and takes effect at the next launch (the session is not re-launched).
// A center without these items, or an agent kind without any, draws nothing.
import { extraOptionsOf, fetchAgentOptions, fetchSessionAgentOptions, optionValueMap, sessionSetAgentOption, type AgentOptionSpec } from "../api/agent-options";
import { agentOf } from "../composables/agentView";
import type { Session } from "../types";

const props = defineProps<{ name: string; row?: Session; disabled?: boolean }>();
const emit = defineEmits<{ updated: [] }>();

const all = ref<{ id: string; options: AgentOptionSpec[] }[] | null>(null);
const saved = ref<Record<string, string>>({});
const input = ref<Record<string, string>>({});
const busy = ref<string | null>(null);
const error = ref<string | null>(null);
const done = ref<string | null>(null);

const kind = computed(() => agentOf(props.row));
const specs = computed<AgentOptionSpec[]>(() => (all.value ? extraOptionsOf(all.value, kind.value) : []));
const changed = (key: string) => (input.value[key] ?? "").trim() !== (saved.value[key] ?? "");

async function load() {
  error.value = null;
  try {
    const [a, v] = await Promise.all([fetchAgentOptions(), fetchSessionAgentOptions(props.name)]);
    all.value = a;
    saved.value = optionValueMap(v);
    input.value = { ...saved.value };
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
// the agent's kind changed in the same dialog: the items differ, read them again
watch(kind, load);

async function send(spec: AgentOptionSpec, value: string | null) {
  if (busy.value) return;
  busy.value = spec.key;
  error.value = null;
  done.value = null;
  try {
    saved.value = optionValueMap(await sessionSetAgentOption(props.name, spec.key, value));
    input.value = { ...input.value, [spec.key]: saved.value[spec.key] ?? "" };
    done.value = `${spec.label} を ${saved.value[spec.key] ?? "既定"} にした（次の起動から反映）`;
    emit("updated");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div v-if="specs.length || error" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-agent-options">
    <UFormField v-for="spec in specs" :key="spec.key" :label="spec.label" :help="spec.help ?? undefined">
      <div class="flex flex-wrap items-center gap-2">
        <USelect
          v-if="spec.kind === 'select' && spec.choices"
          v-model="input[spec.key]"
          class="min-w-0 flex-1"
          :items="spec.choices"
          placeholder="既定"
          :disabled="disabled || !!busy"
          :data-testid="`settings-agent-option-${spec.key}-input`"
        />
        <UInput v-else v-model="input[spec.key]" class="min-w-0 flex-1" placeholder="既定" :disabled="disabled || !!busy" :data-testid="`settings-agent-option-${spec.key}-input`" />
        <UButton
          :label="`${spec.label} を保存`"
          size="sm"
          :loading="busy === spec.key"
          :disabled="disabled || !!busy || !changed(spec.key)"
          :data-testid="`settings-agent-option-${spec.key}-save`"
          @click="send(spec, (input[spec.key] ?? '').trim() || null)"
        />
        <UButton
          label="既定に戻す"
          size="sm"
          color="neutral"
          variant="subtle"
          :disabled="disabled || !!busy || !saved[spec.key]"
          :data-testid="`settings-agent-option-${spec.key}-default`"
          @click="send(spec, null)"
        />
      </div>
    </UFormField>
    <p v-if="specs.length" class="text-cork-muted text-xs">保存だけする（次の起動から使う。起こし直さない）</p>
    <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-agent-options-done">{{ done }}</p>
    <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-agent-options-error">{{ error }}</p>
  </div>
</template>
