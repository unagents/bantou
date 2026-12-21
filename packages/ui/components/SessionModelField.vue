<script setup lang="ts">
// W33: the session's own model in its settings dialog. A choice from the agent's list (no free input) + "back to the default".
// Saved on its own (`setSessionModel`), apart from the other settings: a running session may be re-launched now (the conversation
// continues) or take it at its next launch; a stopped / sleeping one only saves. The agent's own pick is a later step.
import { sessionSetModel } from "../api";
import { fetchKindModels, type KindModels } from "../api/center";
import { agentName, agentOf, modelDefaultNote, modelLabel } from "../composables/agentView";
import { modelSaveErrorText, sessionModelLine } from "../api/session-model-text";
import { isCut } from "../api/remote-agent-text";
import type { Session } from "../types";

const props = defineProps<{ name: string; row?: Session; disabled?: boolean }>();
const emit = defineEmits<{ updated: [] }>();

/** The model the session has now (as far as this dialog knows; updated after a save). undefined: the center does not tell it (older). */
const current = ref<string | null | undefined>(props.row?.model);
const input = ref<string | null>(props.row?.model ?? null);
/** The kinds' lists. undefined: reading; null: the center has none (older); [] / rows otherwise. */
const kinds = ref<KindModels[] | null | undefined>(undefined);
const listError = ref<string | null>(null);
async function loadKinds() {
  try {
    kinds.value = await fetchKindModels();
    listError.value = null;
  } catch (e) {
    kinds.value = [];
    listError.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(loadKinds);
// another kind: its list
watch(() => props.row?.agent, loadKinds);
const kindModels = computed(() => (kinds.value ? kinds.value.find((k) => k.id === agentOf(props.row)) : undefined));
const modelChoices = computed(() => (kinds.value === null ? null : (kindModels.value?.models ?? [])));
const listReason = computed(() => listError.value ?? (kindModels.value && !kindModels.value.catalogAvailable ? (kindModels.value.catalogReason ?? "モデルの一覧を用意できません") : kinds.value && !kindModels.value ? "このエージェントの一覧がありません" : null));
/** The listed name of a model id (the list this dialog chooses from); an id not on the list stays as it is. */
const nameOf = (id: string | null | undefined): string | null | undefined => (id ? (kindModels.value?.models.find((m) => m.id === id)?.label ?? id) : id);
const when = ref<"now" | "next">("next");
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<string | null>(null);
/** The "work is interrupted" confirmation is shown (once per save). */
const confirming = ref<null | { model: string | null }>(null);

const modelLine = computed(() => (props.row ? sessionModelLine(props.row) : null));
const supported = computed(() => current.value !== undefined);
const running = computed(() => !!props.row && !props.row.sleeping && (props.row.state === "connected" || props.row.state === "starting"));
const working = computed(() => props.row?.activity === "working");
const next = computed<string | null>(() => input.value || null);
const changed = computed(() => next.value !== (current.value ?? null));
/** What 「既定に戻す」 goes back to: the agent's own default model on a center with the model rule (it tells `modelSource`), else the older center's order. */
const help = computed(() => {
  const back = props.row?.modelSource !== undefined ? "エージェントの既定のモデルに戻す（center の設定 → エージェント で決める）" : `既定（${modelDefaultNote(agentOf(props.row))}）`;
  return `${agentName(props.row)} のモデルを一覧から選ぶ。「既定に戻す」= ${back}`;
});
/** Not supported: one sentence (with no lists either, the choice part already says the center is old). */
const oldHelp = computed(() => (kinds.value ? "この center は session ごとのモデルに対応していない（center の更新が要る）" : undefined));
/** The model the launch really uses now (W38; absent on an older center). */
const effective = ref<string | null | undefined>(props.row?.effectiveModel);
// follow the row (the list is read again after a save or by another client)
watch(() => props.row?.effectiveModel, (v) => {
  effective.value = v;
});
// R22: the agent's kind changed in the same dialog (the center drops the model) or another client saved: follow the row's model.
// What the user is typing (input differs from the shown "current") is kept.
watch(() => props.row?.model, (v) => {
  if (v === current.value) return;
  const typing = (input.value ?? null) !== (current.value ?? null);
  current.value = v;
  if (!typing) input.value = v ?? null;
});
/**
 * W38: why "now" cannot re-launch, as far as the row tells (the center checks the same before re-launching, like a resession:
 * input locked, waiting for the user, stalled at startup, a remote cap's work). null = it may.
 */
const restartBlocked = computed<string | null>(() => {
  const r = props.row;
  if (!r) return null;
  if (r.inputLocked) return "起動の途中（入力の停止中）";
  if (r.activity === "needs-input") return "許可や問いの返答待ち";
  if (r.remote && r.remote.running > 0) return `remote の指示が ${r.remote.running} 件動いている`;
  if (r.remote && r.remote.waitingReply > 0) return `返答待ちの ask / approve が ${r.remote.waitingReply} 件ある`;
  return null;
});
watch(restartBlocked, (b) => {
  if (b && when.value === "now") when.value = "next";
});

// the question was about the choice at that press: another choice (or another time) asks again
watch([input, when], () => (confirming.value = null));

async function send(model: string | null, force = false) {
  if (busy.value) return;
  const restart = running.value && when.value === "now" && !restartBlocked.value;
  if (restart && working.value && !force) {
    confirming.value = { model };
    return;
  }
  confirming.value = null;
  busy.value = true;
  error.value = null;
  done.value = null;
  try {
    const r = await sessionSetModel(props.name, model, restart, restart && working.value && force);
    current.value = r.model;
    input.value = r.model ?? null;
    // the center tells the launch's model (R20). An older one does not: back to the session's own or plain "default"
    effective.value = r.effectiveModel !== undefined ? r.effectiveModel : r.model;
    done.value = restart && r.modelRestarted === false
      ? `モデルを ${modelLabel(nameOf(r.model))} にした（保存は済み）。今は起こし直せない（${r.modelRestartReason ?? "理由不明"}）。次の起動から反映する`
      : restart
      ? `モデルを ${modelLabel(nameOf(r.model))} にして起こし直した`
      : running.value
        ? `モデルを ${modelLabel(nameOf(r.model))} にした（次の起動から反映）`
        : `モデルを ${modelLabel(nameOf(r.model))} にした（保存だけ。止まっている・眠っている session は次の起動から使う）`;
    emit("updated");
  } catch (e) {
    // refused: the shown choice goes back to what the session has. No answer (it may or may not be saved): the choice stays, to save again
    if (!isCut(e)) input.value = current.value ?? null;
    error.value = modelSaveErrorText(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-model">
    <UFormField label="モデル" :help="supported ? help : oldHelp">
      <div class="flex flex-wrap items-center gap-2">
        <!-- min-w: at phone width the two buttons go to the next line together, not the choice into a sliver -->
        <div class="min-w-48 flex-1">
          <AgentModelSelect
            v-model="input"
            :models="modelChoices"
            :unavailable-reason="listReason"
            :loading="kinds === undefined"
            :disabled="!supported || disabled || busy"
            testid="settings-model-input"
          />
        </div>
        <div class="flex items-center gap-2">
          <UButton
            label="モデルを保存"
            size="sm"
            :loading="busy"
            :disabled="!supported || disabled || busy || !changed"
            data-testid="settings-model-save"
            @click="send(next)"
          />
          <UButton
            label="既定に戻す"
            size="sm"
            color="neutral"
            variant="subtle"
            :disabled="!supported || disabled || busy || (row?.modelSource ? row.modelSource !== 'OVERRIDE' : current === null)"
            data-testid="settings-model-default"
            @click="send(null)"
          />
        </div>
      </div>
    </UFormField>
    <p v-if="supported && !modelLine" class="text-cork-muted text-xs" data-testid="settings-model-current">今: {{ modelLabel(nameOf(current), current ? undefined : effective) }}</p>
    <p v-if="modelLine" class="text-xs" :class="modelLine.unlisted ? 'text-cork-warning-text' : 'text-cork-muted'" data-testid="settings-model-current">今: {{ modelLine.text }}</p>
    <URadioGroup
      v-if="supported && running"
      v-model="when"
      size="sm"
      :items="[
        { label: '次の起動から反映する', value: 'next' },
        { label: '今すぐ起こし直して反映する（会話は続く）', value: 'now', disabled: !!restartBlocked },
      ]"
      data-testid="settings-model-when"
    />
    <p v-if="supported && running && restartBlocked" class="text-cork-muted text-xs" data-testid="settings-model-restart-blocked">
      今は起こし直せない（{{ restartBlocked }}）。次の起動から反映する
    </p>
    <p v-else-if="supported && !running" class="text-cork-muted text-xs" data-testid="settings-model-stopped-note">
      この session は動いていないので、保存だけする（次の起動から使う）
    </p>
    <div v-if="confirming" class="border-warning flex flex-wrap items-center gap-2 rounded border p-2 text-xs" role="alert" data-testid="settings-model-confirm">
      <span class="min-w-48 flex-1">この session は作業中。今すぐ起こし直すと、今の作業が中断される。続ける？</span>
      <UButton size="xs" color="warning" label="中断して反映する" data-testid="settings-model-confirm-ok" @click="send(confirming.model, true)" />
      <UButton size="xs" color="neutral" variant="subtle" label="やめる" data-testid="settings-model-confirm-cancel" @click="confirming = null" />
    </div>
    <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-model-done">{{ done }}</p>
    <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-model-error">{{ error }}</p>
  </div>
</template>
