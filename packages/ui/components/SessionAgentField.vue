<script setup lang="ts">
// W44: the session's own agent in its settings dialog (setSessionAgent; docs/design/named-agents.md 6).
// Pick a named agent (defaults included). Same kind: a running session is re-launched and resumes (the conversation goes on).
// Another kind: the conversation starts anew (asked first; only then acknowledgeNewConversation: true). A running session too (D141):
// the center makes a substitute handoff and re-launches it with the new agent (asked first; work in progress stops). An older center
// refuses that; its refusal is shown as the former text.
import { fetchAgents, type CenterAgent } from "../api";
import { isSchemaRejection } from "../api/session-changes-util";
import { fetchSessionAgentInstructions, sessionSetAgentInstructions } from "../api/agent-instructions";
import { agentInstructionsError } from "../api/agent-instructions-util";
import { namedAgentList, sessionAgentSet, type NamedAgent } from "../api/center";
import { agentKindLabel, handoffNoteOf, isRunningKindChangeRefusal, KIND_CHANGE_CONFIRM, namedAgentChoices, RUNNING_KIND_CHANGE_CONFIRM, runningKindChangeRefusalText } from "../composables/namedAgents";
import { agentMissing, agentOf, namedAgentOf } from "../composables/agentView";
import type { Session } from "../types";

const props = defineProps<{ name: string; row?: Session; disabled?: boolean }>();
const emit = defineEmits<{ updated: [] }>();

/** Named agents (defaults included). null = not loaded yet; "old" = the center has no named agents / no setSessionAgent. */
const list = ref<NamedAgent[] | null | "old">(null);
const kinds = ref<CenterAgent[]>([]);
/** The kind as shown, by the center's label. */
const kindLabel = (kind: string) => agentKindLabel(kind, kinds.value);
const loadFailed = ref(false);
/** The agent the session has now (updated after a save). */
const currentId = ref<string | undefined>(props.row?.agentId ?? undefined);
const currentName = ref<string | undefined>(props.row?.agentName ?? undefined);
const currentKind = ref<string>(agentOf(props.row));
const pick = ref<string>(props.row?.agentId ?? "");
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<string | null>(null);
/** The "a new conversation starts" confirmation is shown. */
const confirming = ref(false);
// Below the list box: the extra instructions of the picked agent for this session (the session settings' `agentInstructions`).
// Saved on its own; used from the next launch while the session runs that agent (after the center-wide and the session's instructions).
/** This session's texts per agent (agent id → text). null = not loaded, or the center does not have them (the part is hidden). */
const instr = ref<Record<string, string> | null>(null);
/** Unsaved text per agent id (kept while another agent is picked in the list box). */
const instrDraft = ref<Record<string, string>>({});
const instrBusy = ref(false);
const instrLoadFailed = ref(false);
const instrError = ref<string | null>(null);
const instrDone = ref<string | null>(null);

const supported = computed(() => Array.isArray(list.value) && currentId.value !== undefined);
const oldReason = "この center は session ごとの agent の入れ替えに対応していない（center の更新が要る）";
// the same as the center: not asleep and not stopped / error = running (R22)
const running = computed(() => !!props.row && !props.row.sleeping && props.row.state !== "stopped" && props.row.state !== "error");
/**
 * R22: why the session cannot switch now, as far as the row tells (the center checks the same; the model field's restartBlocked).
 * A switch always re-launches a running session, so there is no "from the next launch" way: save stays off. null = it may.
 */
const busyReason = computed<string | null>(() => {
  const r = props.row;
  if (!r || !running.value) return null;
  if (r.activity === "working") return "作業中";
  if (r.inputLocked) return "起動の途中（入力の停止中）";
  if (r.activity === "needs-input") return "許可や問いの返答待ち（needs-input）";
  if (r.remote && r.remote.running > 0) return `remote の指示が ${r.remote.running} 件動いている`;
  if (r.remote && r.remote.waitingReply > 0) return `返答待ちの ask / approve が ${r.remote.waitingReply} 件ある`;
  return null;
});
/** The center's refusal without the internal argument's name in parentheses (e.g. "（acknowledgeNewConversation …）"). */
const plainRefusal = (m: string) => m.replace(/[（(][^（）()]*acknowledgeNewConversation[^（）()]*[）)]/g, "").trim();
const items = computed(() =>
  namedAgentChoices(Array.isArray(list.value) ? list.value : [], (kind) => {
    const a = kinds.value.find((x) => x.id === kind);
    return a ? { ok: a.available, reason: a.reason } : { ok: true };
  }, kinds.value),
);
const picked = computed(() => (Array.isArray(list.value) ? list.value.find((a) => a.id === pick.value) : undefined) ?? null);
const current = computed(() => (Array.isArray(list.value) ? list.value.find((a) => a.id === currentId.value) : undefined) ?? null);
const changed = computed(() => !!picked.value && picked.value.id !== currentId.value);
/** The list box's items: label / value / disabled only. A disabled one carries its reason in the label (it cannot be picked to read it below). */
const selectItems = computed(() => items.value.map((i) => ({ label: i.disabled && i.description ? `${i.label} — ${i.description}` : i.label, value: i.value, disabled: i.disabled })));
/** The note of the picked item (e.g. it needs a login). */
const pickedNote = computed(() => items.value.find((i) => i.value === pick.value)?.description ?? null);
/** The agent whose text the text area edits: the one picked in the list box (the current one until another is picked). */
const instrTarget = computed(() => picked.value ?? current.value);
const instrSaved = computed(() => {
  const id = instrTarget.value?.id;
  return id ? (instr.value?.[id] ?? "") : "";
});
const instrText = computed<string>({
  get: () => {
    const id = instrTarget.value?.id;
    return id ? (instrDraft.value[id] ?? instrSaved.value) : "";
  },
  set: (v) => {
    const id = instrTarget.value?.id;
    if (id) instrDraft.value = { ...instrDraft.value, [id]: v };
  },
});
const instrProblem = computed(() => agentInstructionsError(instrText.value));
const instrChanged = computed(() => (instrText.value.trim() ? instrText.value : "") !== instrSaved.value);
const kindChange = computed(() => !!picked.value && picked.value.kind !== currentKind.value);
/** Why the save is not possible here (before asking the center). */
const blocked = computed(() => {
  if (!changed.value) return null;
  if (busyReason.value) return `今は入れ替えられない（${busyReason.value}）。終わってから、またはスリープさせてから替える`;
  return null;
});
const note = computed(() => {
  if (!changed.value || blocked.value) return null;
  if (kindChange.value && running.value) return `${kindLabel(currentKind.value)} から ${kindLabel(picked.value!.kind)} に替えると、center が今の会話から引継ぎを作り、新しいエージェントで起動し直す（眠りを経ない。作業中ならその作業は止まる）。model の設定も既定に戻る`;
  if (kindChange.value) return `${kindLabel(currentKind.value)} から ${kindLabel(picked.value!.kind)} に替えると、会話は引き継がれない（新しい会話で始まる）。model の設定も既定に戻る。${handoffNoteOf(props.row) ?? "引継ぎは次に起こした時に渡る"}`;
  return running.value ? "session を起こし直して切り替える（会話は続く）" : "保存だけする（止まっている・眠っている session は起こさない。次の起動から使う）";
});
/** W54: the session's agent cannot be found (the center keeps it in error with the reason); gone once another agent is saved. */
const repicked = ref(false);
const missing = computed(() => (repicked.value ? null : agentMissing(props.row)));
const currentLabel = computed(() => {
  const k = kindLabel(currentKind.value);
  const c = current.value;
  if (c) return `${c.name}（${k}）`;
  const n = namedAgentOf({ agent: currentKind.value, agentId: currentId.value, agentName: currentName.value });
  return n ? `${n}（${k}）` : k;
});

onMounted(() => {
  fetchAgents().then((l) => (kinds.value = l)).catch(() => (kinds.value = []));
  if (props.row?.agentId == null) {
    list.value = "old";
    return;
  }
  fetchSessionAgentInstructions(props.name)
    .then((m) => (instr.value = m))
    .catch(() => (instrLoadFailed.value = true));
  namedAgentList()
    .then((l) => (list.value = l))
    .catch((e) => {
      if (isSchemaRejection(e)) list.value = "old";
      else loadFailed.value = true;
    });
});

async function save(acknowledged = false) {
  if (busy.value || !picked.value || !changed.value || blocked.value) return;
  if (kindChange.value && !acknowledged) {
    confirming.value = true;
    return;
  }
  confirming.value = false;
  busy.value = true;
  error.value = null;
  done.value = null;
  const wasRunning = running.value;
  const wasKindChange = kindChange.value;
  try {
    const r = await sessionAgentSet(props.name, picked.value.id, kindChange.value && acknowledged);
    currentId.value = r.agentId;
    currentName.value = r.agentName;
    currentKind.value = r.agent;
    pick.value = r.agentId;
    repicked.value = true;
    const shown = namedAgentOf(r) ?? kindLabel(r.agent);
    done.value = (wasRunning ? `agent を ${shown} にして起こし直した` : `agent を ${shown} にした（起こしていない）`) + (wasKindChange ? "。model の設定は既定に戻った" : "");
    emit("updated");
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    error.value = isSchemaRejection(e) ? oldReason : isRunningKindChangeRefusal(m) ? runningKindChangeRefusalText(kindLabel(currentKind.value), kindLabel(picked.value.kind)) : plainRefusal(m);
  } finally {
    busy.value = false;
  }
}

/** Save the picked agent's text for this session (blank = remove). Used from the next launch; the session is not re-launched. */
async function saveInstr() {
  const t = instrTarget.value;
  if (!t || instrBusy.value || !instrChanged.value || instrProblem.value) return;
  instrBusy.value = true;
  instrError.value = null;
  instrDone.value = null;
  const text = instrText.value;
  try {
    instr.value = await sessionSetAgentInstructions(props.name, t.id, text);
    const { [t.id]: _saved, ...rest } = instrDraft.value;
    instrDraft.value = rest;
    instrDone.value = text.trim() ? `${t.name} の追加指示を保存した（次の起動から使う）` : `${t.name} の追加指示を消した（次の起動から付かない）`;
    emit("updated");
  } catch (e) {
    instrError.value = isSchemaRejection(e) ? "この center はエージェントごとの追加指示に対応していない（center の更新が要る）" : e instanceof Error ? e.message : String(e);
  } finally {
    instrBusy.value = false;
  }
}
</script>

<template>
  <div class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-agent">
    <UFormField label="エージェント" :help="supported ? 'center の設定 → エージェント で追加したものから選ぶ' : loadFailed ? 'エージェントの一覧を読めなかった' : list === null ? undefined : oldReason">
      <p class="text-cork-muted text-xs" data-testid="settings-agent-current">今: {{ currentLabel }}</p>
      <p v-if="missing" class="text-cork-danger-text text-xs whitespace-pre-wrap" role="alert" data-testid="settings-agent-missing">今の agent が見つからない。下から選び直して保存する（{{ missing }}）</p>
    </UFormField>
    <template v-if="supported">
      <USelect v-model="pick" :items="selectItems" value-key="value" class="w-full" placeholder="エージェントを選ぶ" :disabled="disabled || busy" data-testid="settings-agent-pick" />
      <p v-if="pickedNote" class="text-cork-muted text-xs" data-testid="settings-agent-pick-note">{{ pickedNote }}</p>
      <p v-if="blocked" class="text-cork-danger-text text-xs" role="alert" data-testid="settings-agent-blocked">{{ blocked }}</p>
      <p v-else-if="note" class="text-cork-muted text-xs" data-testid="settings-agent-note">{{ note }}</p>
      <div>
        <UButton label="エージェントを保存" size="sm" :loading="busy" :disabled="disabled || busy || !changed || !!blocked" data-testid="settings-agent-save" @click="save()" />
      </div>
      <div v-if="confirming" class="border-warning flex flex-wrap items-center gap-2 rounded border p-2 text-xs" role="alert" data-testid="settings-agent-confirm">
        <span class="flex-1">{{ running ? RUNNING_KIND_CHANGE_CONFIRM : KIND_CHANGE_CONFIRM }}</span>
        <UButton size="xs" color="warning" label="新しい会話で替える" data-testid="settings-agent-confirm-ok" @click="save(true)" />
        <UButton size="xs" color="neutral" variant="subtle" label="やめる" data-testid="settings-agent-confirm-cancel" @click="confirming = false" />
      </div>
      <div v-if="instr && instrTarget" class="flex flex-col gap-1" data-testid="settings-agent-instructions-section">
        <UFormField :label="`${instrTarget.name} の追加指示`" help="この session が上で選んだエージェントで動く時だけ、共通の追加指示・この session の追加指示の後ろに足す文。空なら付けない">
          <UTextarea v-model="instrText" :rows="4" autoresize :maxrows="14" class="w-full" :disabled="instrBusy" data-testid="settings-agent-instructions" />
        </UFormField>
        <p v-if="instrTarget.id !== currentId" class="text-cork-muted text-xs" data-testid="settings-agent-instructions-other">今のエージェントの文ではない。この session を {{ instrTarget.name }} に替えた時から使う</p>
        <p v-if="instrProblem" class="text-cork-danger-text text-xs" role="alert" data-testid="settings-agent-instructions-problem">{{ instrProblem }}</p>
        <div>
          <UButton label="このエージェントの追加指示を保存" size="sm" :loading="instrBusy" :disabled="instrBusy || !instrChanged || !!instrProblem" data-testid="settings-agent-instructions-save" @click="saveInstr" />
        </div>
        <p class="text-cork-muted text-xs">保存だけする（次の起動から使う。起こし直さない）</p>
        <p v-if="instrDone" class="text-cork-muted text-xs" data-testid="settings-agent-instructions-done">{{ instrDone }}</p>
        <p v-if="instrError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-agent-instructions-error">{{ instrError }}</p>
      </div>
      <p v-else-if="instrLoadFailed" class="text-cork-muted text-xs" data-testid="settings-agent-instructions-load-failed">エージェントごとの追加指示を読めなかった</p>
    </template>
    <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-agent-done">{{ done }}</p>
    <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-agent-error">{{ error }}</p>
  </div>
</template>
