<script setup lang="ts">
// W44: the session's own agent in its settings dialog (setSessionAgent; docs/design/named-agents.md 6).
// Pick a named agent (defaults included). Same kind: a running session is re-launched and resumes (the conversation goes on).
// Another kind: the conversation starts anew (asked first; only then acknowledgeNewConversation: true), and only for a sleeping /
// stopped session (a running one has to be put to sleep first; the center refuses it too).
import { fetchAgents, type CenterAgent } from "../api";
import { isSchemaRejection } from "../api/session-changes-util";
import { namedAgentList, sessionAgentSet, type NamedAgent } from "../api/center";
import { agentKindLabel, handoffNoteOf, KIND_CHANGE_CONFIRM, namedAgentChoices } from "../composables/namedAgents";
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
const kindChange = computed(() => !!picked.value && picked.value.kind !== currentKind.value);
/** Why the save is not possible here (before asking the center). */
const blocked = computed(() => {
  if (!changed.value) return null;
  if (kindChange.value && running.value) return `種類が替わる（${kindLabel(currentKind.value)} → ${kindLabel(picked.value!.kind)}）入れ替えは、先に session をスリープさせてから替えられる`;
  if (busyReason.value) return `今は入れ替えられない（${busyReason.value}）。終わってから、またはスリープさせてから替える`;
  return null;
});
const note = computed(() => {
  if (!changed.value || blocked.value) return null;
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
    error.value = isSchemaRejection(e) ? oldReason : plainRefusal(e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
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
      <URadioGroup v-model="pick" :items="items" value-key="value" :disabled="disabled || busy" data-testid="settings-agent-pick" />
      <p v-if="blocked" class="text-cork-danger-text text-xs" role="alert" data-testid="settings-agent-blocked">{{ blocked }}</p>
      <p v-else-if="note" class="text-cork-muted text-xs" data-testid="settings-agent-note">{{ note }}</p>
      <div>
        <UButton label="エージェントを保存" size="sm" :loading="busy" :disabled="disabled || busy || !changed || !!blocked" data-testid="settings-agent-save" @click="save()" />
      </div>
      <div v-if="confirming" class="border-warning flex flex-wrap items-center gap-2 rounded border p-2 text-xs" role="alert" data-testid="settings-agent-confirm">
        <span class="flex-1">{{ KIND_CHANGE_CONFIRM }}</span>
        <UButton size="xs" color="warning" label="新しい会話で替える" data-testid="settings-agent-confirm-ok" @click="save(true)" />
        <UButton size="xs" color="neutral" variant="subtle" label="やめる" data-testid="settings-agent-confirm-cancel" @click="confirming = false" />
      </div>
    </template>
    <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-agent-done">{{ done }}</p>
    <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-agent-error">{{ error }}</p>
  </div>
</template>
