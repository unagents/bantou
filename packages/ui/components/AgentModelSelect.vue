<script setup lang="ts">
// The model choice of one agent (a list only, no free input). Where the list comes from is not known here: the caller gives it
// either as the center's `kind` (add wizard / change form) or as plain `models` (session screens, another server's list).
import type { KindModels } from "../api/center";

/** One choice. `disabled` + `reason`: shown but not selectable, with the reason. */
export type ModelChoice = { id: string; label: string; disabled?: boolean; reason?: string | null };

const value = defineModel<string | null>({ required: true });
const props = defineProps<{
  /** The kind's list. null: the center cannot give lists (an older one). */
  kind?: KindModels | null;
  /** Plain list (instead of `kind`). null: it cannot be had (an older center): "一覧を取れない". */
  models?: ModelChoice[] | null;
  recommendedModelId?: string | null;
  /** With `models`: why the list is not usable (shown instead of the select). */
  unavailableReason?: string | null;
  /** The saved model of a row being changed: shown when it is not in the list or not decided. */
  current?: { id: string | null | undefined; usable: boolean | null | undefined } | null;
  loading?: boolean;
  required?: boolean;
  disabled?: boolean;
  /** Visible label text (also the select's accessible name). */
  label?: string;
  testid: string;
}>();
const viaModels = computed(() => props.models !== undefined || props.kind === undefined);
const list = computed<ModelChoice[]>(() => (viaModels.value ? (props.models ?? []) : (props.kind?.models ?? [])));
const recommended = computed(() => (viaModels.value ? props.recommendedModelId : props.kind?.recommendedModelId));
const items = computed(() => list.value.map((m) => ({ label: `${m.label}${m.id === recommended.value ? "（推奨）" : ""}${m.disabled ? `（選べない: ${m.reason ?? "使えない"}）` : ""}`, value: m.id, disabled: !!m.disabled })));
/** The saved value is not in the list: shown as it is, never replaced by another. */
const orphan = computed(() => !!value.value && !list.value.some((m) => m.id === value.value));
const available = computed(() => (viaModels.value ? props.models != null && !props.unavailableReason : !!props.kind?.catalogAvailable));
const notice = computed(() => {
  const c = props.current;
  if (c && props.kind?.catalogAvailable) {
    if (!c.id) return "既定のモデルが未定です。選び直してください";
    if (c.usable === false) return `今のモデル「${c.id}」は選べる一覧に無いです。選び直してください`;
  }
  if (viaModels.value && available.value && orphan.value) return `今のモデル「${value.value}」は今は使えません（一覧に無い）。選び直してください`;
  return null;
});
const reason = computed(() => (viaModels.value ? (props.unavailableReason ?? "モデルの一覧を取れません") : (props.kind?.catalogReason ?? "モデルの一覧を用意できません")));
const selectId = useId();
const noticeId = useId();
</script>

<template>
  <div class="flex flex-col gap-1" :data-testid="testid">
    <label v-if="label" :for="selectId" class="text-cork-text text-sm">{{ label }}<span v-if="required" class="text-cork-danger-text"> *</span></label>
    <p v-if="loading" class="text-cork-muted text-xs" :data-testid="`${testid}-loading`" role="status">読み込み中…</p>
    <p v-else-if="viaModels ? models === null : kind === null" class="text-cork-muted text-xs" :data-testid="`${testid}-old`">
      {{ viaModels ? "一覧を取れません（center が古い）。center を更新すると選べます" : "center を更新すると選べます" }}
    </p>
    <p v-else-if="!available" class="text-cork-warning-text text-xs" :data-testid="`${testid}-unavailable`">選べません。{{ reason }}</p>
    <template v-else>
      <select
        :id="selectId"
        :value="value ?? ''"
        :disabled="disabled"
        :required="required"
        :aria-label="label ? undefined : 'モデル'"
        :aria-describedby="notice ? noticeId : undefined"
        class="border-cork-border bg-cork-surface text-cork-text min-h-11 w-full rounded border px-2 text-sm"
        :data-testid="`${testid}-select`"
        @change="value = ($event.target as HTMLSelectElement).value || null"
      >
        <option value="" disabled>{{ required ? "選んでください" : "既定" }}</option>
        <option v-if="orphan" :value="value!" disabled>{{ value }}（今は使えない）</option>
        <option v-for="i in items" :key="i.value" :value="i.value" :disabled="i.disabled">{{ i.label }}</option>
      </select>
      <p v-if="notice" :id="noticeId" class="text-cork-warning-text text-xs" :data-testid="`${testid}-notice`">{{ notice }}</p>
    </template>
  </div>
</template>
