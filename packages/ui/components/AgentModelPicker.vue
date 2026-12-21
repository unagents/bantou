<script setup lang="ts">
// "Pick an agent -> pick a model from its list" as one part. Everything comes in by props and goes out by events: it does not know
// where the list is from (this center, or a remote Server's), so the remote-agent choice can use it with another list.
import type { ModelChoice } from "./AgentModelSelect.vue";
import { pickAgent } from "../api/agent-model-logic";

export type PickerAgent = {
  id: string;
  label: string;
  /** Not selectable (shown with `reason`). */
  disabled?: boolean;
  reason?: string | null;
  /** The agent's model list. null: it cannot be had (an older center). */
  models: ModelChoice[] | null;
  recommendedModelId?: string | null;
  /** The model a newly picked agent starts with (null: not decided). */
  defaultModelId?: string | null;
  /** Why the model list is not usable now. */
  unavailableReason?: string | null;
};

const agentId = defineModel<string | null>("agentId", { required: true });
const modelId = defineModel<string | null>("modelId", { required: true });
const props = withDefaults(defineProps<{
  agents: PickerAgent[];
  loading?: boolean;
  required?: boolean;
  disabled?: boolean;
  agentLabel?: string;
  modelLabel?: string;
  /** Shown when `agents` is empty. */
  emptyText?: string;
  testid: string;
}>(), { agentLabel: "エージェント", modelLabel: "モデル", emptyText: "選べるエージェントがありません" });

const picked = computed(() => props.agents.find((a) => a.id === agentId.value) ?? null);
const note = computed(() => picked.value?.disabled ? (picked.value.reason ?? "このエージェントは使えません") : null);
const id = useId();
function onAgent(e: Event) {
  const next = (e.target as HTMLSelectElement).value || null;
  const r = pickAgent(props.agents, { agentId: agentId.value, modelId: modelId.value }, next);
  if (r.agentId === agentId.value) return;
  agentId.value = r.agentId;
  modelId.value = r.modelId;
}
</script>

<template>
  <div class="flex flex-col gap-3" :data-testid="testid">
    <div class="flex flex-col gap-1">
      <label :for="id" class="text-cork-text text-sm">{{ agentLabel }}<span v-if="required" class="text-cork-danger-text"> *</span></label>
      <p v-if="loading" class="text-cork-muted text-xs" role="status" :data-testid="`${testid}-loading`">読み込み中…</p>
      <p v-else-if="!agents.length" class="text-cork-muted text-xs" :data-testid="`${testid}-empty`">{{ emptyText }}</p>
      <select
        v-else
        :id="id"
        :value="agentId ?? ''"
        :disabled="disabled"
        :aria-describedby="note ? `${id}-note` : undefined"
        class="border-cork-border bg-cork-surface text-cork-text min-h-11 w-full rounded border px-2 text-sm"
        :data-testid="`${testid}-agent`"
        @change="onAgent"
      >
        <option value="" disabled>選んでください</option>
        <option v-for="a in agents" :key="a.id" :value="a.id" :disabled="a.disabled">{{ a.label }}{{ a.disabled ? `（選べない: ${a.reason ?? "使えない"}）` : "" }}</option>
      </select>
      <p v-if="note" :id="`${id}-note`" class="text-cork-warning-text text-xs" :data-testid="`${testid}-agent-note`">{{ note }}</p>
    </div>
    <AgentModelSelect
      v-if="picked"
      v-model="modelId"
      :models="picked.models"
      :recommended-model-id="picked.recommendedModelId"
      :unavailable-reason="picked.unavailableReason"
      :loading="loading"
      :required="required"
      :disabled="disabled"
      :label="modelLabel"
      :testid="`${testid}-model`"
    />
  </div>
</template>
