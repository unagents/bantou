<script setup lang="ts">
// The model choice of one agent (a list only, no free input). Where the list comes from is not known here: the caller gives it
// either as the center's `kind` (add wizard / change form) or as plain `models` (session screens, another server's list).
import type { KindModels } from "../api/center";
import { isOrphan, modelItems, modelNotice, type ModelChoice } from "../api/agent-model-logic";

/** One choice. `disabled` + `reason`: shown but not selectable, with the reason. */
export type { ModelChoice };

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
const items = computed(() => modelItems(list.value, recommended.value));
const orphan = computed(() => isOrphan(value.value, list.value));
const available = computed(() => (viaModels.value ? props.models != null && !props.unavailableReason : !!props.kind?.catalogAvailable));
const notice = computed(() => modelNotice({ viaModels: viaModels.value, available: available.value, value: value.value, list: list.value, kind: props.kind, current: props.current }));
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
    <p v-else-if="!items.length && !value" class="text-cork-warning-text text-xs" :data-testid="`${testid}-empty`">選べるモデルがありません</p>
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
        <!-- only while nothing is chosen: next to a chosen model it would be a "既定" that cannot be picked -->
        <option v-if="!value" value="" disabled>{{ required ? "選んでください" : "既定" }}</option>
        <option v-if="orphan" :value="value!" disabled>{{ value }}</option>
        <option v-for="i in items" :key="i.value" :value="i.value" :disabled="i.disabled">{{ i.label }}</option>
      </select>
      <p v-if="notice" :id="noticeId" class="text-cork-warning-text text-xs" :data-testid="`${testid}-notice`">{{ notice }}</p>
    </template>
  </div>
</template>
