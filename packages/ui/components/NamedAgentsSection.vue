<script setup lang="ts">
import { deleteCanPress, deleteConfirmLines, deleteDifferenceText, deleteResultText, type DeletePhase } from "../api/agent-delete-util";
import { agentExecutableCheck, agentLoginAttemptGet, agentLoginCheck, namedAgentDelete, namedAgentDeleteConfirmed, namedAgentDeleteEstimate, namedAgentSetDefault, namedAgentUpdate, agentErrorText, fetchKindModels, type AgentDeleteEstimate, type KindModels, type NamedAgent, type NamedAgentKind } from "../api/center";
import { kindModelsOf } from "../api/agent-model-logic";
import { isSchemaRejection } from "../api/session-changes-util";
import { fetchNoLoginKinds } from "../api/agent-options";
import { useAgentList } from "../composables/agentList";
import { agentKindLabel, agentPathLabel, loginView } from "../composables/namedAgents";
import { agentColorHex, agentColorLabel } from "../composables/agentView";

/** The agents (the center's `namedAgents`): list, add, log in, change and remove. All are alike (named-agents.md A.6). */
const props = defineProps<{ active: boolean }>();
/**
 * W77 (L-b): `left`: the section goes away (a tab switch) with these attempts still starting or waiting for a code; the
 * settings dialog cancels them if it is closed on purpose. `resumed`: one of them was opened again here.
 */
const emit = defineEmits<{ left: [attemptIds: string[]]; resumed: [attemptId: string] }>();

const list = useAgentList();
const rows = list.rows;
const loading = computed(() => list.state.value.kind === "loading");
const unsupported = computed(() => list.state.value.kind === "old");
const loadError = computed(() => (list.state.value.kind === "error" ? list.state.value.message : null));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

/** `quiet`: read again without hiding the list (an open login step under a card stays). A change also arrives by `namedAgentChanged`. */
async function load(quiet = false) {
  await list.reload(quiet);
}
// --- login (L4) ---
/** null: not known yet; false: an old center without the agentLogin API (no login buttons). */
const loginSupported = ref<boolean | null>(null);
// a center with the new fields has it; an older one is asked once
watch(
  () => list.state.value.kind === "ready" && list.legacy.value,
  async (old) => {
    if (!old) return void (loginSupported.value = list.state.value.kind === "ready" ? true : loginSupported.value);
    try {
      await agentLoginAttemptGet("probe");
      loginSupported.value = true;
    } catch (e) {
      loginSupported.value = !isSchemaRejection(e);
    }
  },
);
/** The agent whose login step is open (under its card). */
const loginId = ref<string | null>(null);
const loginNote = ref<{ id: string; text: string; error: boolean } | null>(null);
/** The kinds whose login bantou does not handle (JAI): their rows have no login button and no login items in the menu. */
const noLoginKinds = ref<string[]>([]);
onMounted(() => void fetchNoLoginKinds().then((l) => (noLoginKinds.value = l)).catch(() => {}));
/** The open row's step (W74 M1): closing it on purpose cancels a login still waiting for a code. */
type Step = { cancelPending: () => void; pendingId: () => string | null };
const rowStep = ref<Step | null>(null);
function setRowStep(el: unknown) {
  rowStep.value = (el as Step | null) ?? null;
}
/**
 * W77 (M-A): a step starts a login by itself only right after 「続きを開く」 (or 「ログイン」 on an older center, where there is nothing
 * to choose); used once when the step mounts. A step made again (the list read again) only reads the attempt this section
 * started for that agent.
 */
const loginDirect = ref(false);
const attempts = reactive<Record<string, string>>({});
function onStarted(id: string, attemptId: string) {
  attempts[id] = attemptId;
  emit("resumed", attemptId);
}
onBeforeUnmount(() => {
  const id = rowStep.value?.pendingId();
  if (id) emit("left", [id]);
});
const wizard = ref<{ cancelPending: () => void } | null>(null);
/** W75: the settings dialog was closed on purpose (× / Esc): cancel a login still starting or waiting for a code. */
function cancelPending() {
  rowStep.value?.cancelPending();
  wizard.value?.cancelPending();
}
defineExpose({ cancelPending });
function closeLogin() {
  rowStep.value?.cancelPending();
  loginId.value = null;
}
function openLogin(a: { id: string }, direct = false) {
  if (loginId.value === a.id) return;
  closeLogin();
  loginNote.value = null;
  delete attempts[a.id];
  loginDirect.value = direct || list.legacy.value;
  loginId.value = a.id;
}
/**
 * W77 (L-a): 「続きを開く」 reads the list again first. Still IN_PROGRESS: open it (start hands back the running attempt).
 * Not any more (the list was old): only the list shows the new state; no new login starts.
 */
async function resumeLogin(a: { id: string }) {
  await load(true);
  if (rows.value.find((r) => r.id === a.id)?.loginStatus === "IN_PROGRESS") openLogin(a, true);
}
/** The card's button, the same in every state: it opens the step, and closes the open one. */
function pressLogin(a: NamedAgent) {
  if (loginId.value === a.id) closeLogin();
  else if (a.loginStatus === "IN_PROGRESS") void resumeLogin(a);
  else openLogin(a);
}
const buttonOf = (a: NamedAgent) => {
  const v = loginView(a);
  return loginId.value === a.id ? { label: "閉じる", icon: "i-lucide-x", primary: false } : { label: v.button, icon: "i-lucide-log-in", primary: v.primary };
};
function onLoginDone(ok: boolean) {
  if (ok) void list.afterLogin();
}
async function checkLogin(a: NamedAgent) {
  loginNote.value = null;
  try {
    const r = await agentLoginCheck(a.id);
    loginNote.value = { id: a.id, text: `確かめた。${loginView(r).line}`, error: false };
    await load(true);
  } catch (e) {
    loginNote.value = { id: a.id, text: messageOf(e), error: true };
  }
}
let started = false;
watch(
  () => props.active,
  (v) => {
    if (!v) return;
    if (started) return void load(true);
    started = true;
    void list.start();
  },
  { immediate: true },
);

// --- add (the wizard; the same as the first run's) ---
const wizardOpen = ref(false);
function onWizardChanged() {
  void list.afterLogin(); // an agent was made, or logged in
}

// --- change ---
const editId = ref<string | null>(null);
const editName = ref("");
const editPath = ref("");
const editColor = ref("indigo");
const editError = ref<string | null>(null);
const editSaving = ref(false);
/** What the form started with: only what the user changed from it is sent (another screen's change in the meantime is not put back). */
const editBase = ref({ name: "", path: "", color: "", model: null as string | null });
/** The model picked in the form (null: not picked / untouched; only a picked one is sent). */
const editModel = ref<string | null>(null);
/** null: an older center (no lists). undefined: not read yet. */
const kindModels = ref<KindModels[] | null | undefined>(undefined);
const kindModelOf = (kind: string) => kindModelsOf(kindModels.value, kind);
/** The rows and the removal confirmation say a model by its listed name, so the lists are read with the section (not first at 「変更」). */
async function loadKindModels() {
  // read once; a failed read (`[]`) is tried again at the next 「変更」
  if (kindModels.value === null || kindModels.value?.length) return;
  kindModels.value = await fetchKindModels().catch(() => []);
}
watch(() => list.state.value.kind === "ready" && !list.noModel.value, (ok) => ok && void loadKindModels(), { immediate: true });
const modelShown = (a: NamedAgent) => !list.noModel.value && kindModels.value !== null;
/** The sessions the changed path counts for from their next start (the answer's `sessions`). */
const nextStart = ref<{ id: string; sessions: string[] } | null>(null);

const editCheckResult = ref<{ ok: boolean; text: string; warning?: string | null } | null>(null);
const editChecking = ref(false);
watch(editPath, () => (editCheckResult.value = null));
/** R22: the change form's path check (the same as the add form's). */
async function editCheck(a: NamedAgent) {
  if (!editPath.value.trim()) return;
  editChecking.value = true;
  try {
    const r = await agentExecutableCheck(a.kind, editPath.value.trim());
    editCheckResult.value = r.ok
      ? { ok: true, text: `${r.version ?? "版は不明"}${r.resolvedPath ? `（${r.resolvedPath}）` : ""}`, warning: r.warning ?? null }
      : { ok: false, text: r.reason ?? "使えません" };
  } catch (e) {
    editCheckResult.value = { ok: false, text: messageOf(e) };
  } finally {
    editChecking.value = false;
  }
}

function startEdit(a: NamedAgent) {
  editId.value = a.id;
  editCheckResult.value = null;
  editName.value = a.name;
  editColor.value = a.color ?? "indigo";
  editPath.value = a.path ?? "";
  editError.value = null;
  editModel.value = a.defaultModelUsable ? (a.defaultModelId ?? null) : null;
  editBase.value = { name: editName.value, path: editPath.value, color: editColor.value, model: editModel.value };
  if (!list.noModel.value) void loadKindModels();
}
async function saveEdit(a: NamedAgent) {
  if (editSaving.value) return;
  editSaving.value = true;
  editError.value = null;
  try {
    const path = editPath.value.trim();
    const base = editBase.value;
    const pathChanged = path !== base.path;
    const res = await namedAgentUpdate(a.id, {
      ...(editName.value.trim() !== base.name ? { name: editName.value.trim() } : {}),
      ...(pathChanged ? (path ? { path } : { clearPath: true }) : {}),
      ...(!list.noColor.value && editColor.value !== base.color ? { color: editColor.value } : {}),
      ...(editModel.value && editModel.value !== base.model ? { defaultModelId: editModel.value } : {}),
    });
    nextStart.value = pathChanged && res.sessions.length ? { id: a.id, sessions: res.sessions } : null;
    editId.value = null;
    await load(true);
  } catch (e) {
    editError.value = agentErrorText(e);
    await load(true);
  } finally {
    editSaving.value = false;
  }
}

// --- the new-session default (0.1.112; a 0.1.111 center has none) ---
const defaultSaving = ref(false);
const defaultError = ref<string | null>(null);
/** 「既定にする」: one press at a time; a failure reads the list again, so the old mark comes back. */
async function setDefault(id: string) {
  if (defaultSaving.value) return;
  defaultSaving.value = true;
  defaultError.value = null;
  try {
    await namedAgentSetDefault(id);
    await load(true);
  } catch (e) {
    defaultError.value = agentErrorText(e);
    await load(true);
  } finally {
    defaultSaving.value = false;
  }
}

// --- remove ---
const removeTarget = ref<NamedAgent | null>(null);
const removeError = ref<string | null>(null);
const removeNote = ref<string | null>(null);
/** What the last removal did (the actual counts); stays under the list after the dialog closes. */
const removeResult = ref<string | null>(null);
const removing = ref(false);
const removePhase = ref<DeletePhase>("loading");
const removeEstimate = ref<AgentDeleteEstimate | null>(null);
let removeSeq = 0;
/** The confirmation is under the list: brought into view when it opens and when its lines are there (a long list / phone: else nothing seems to happen). */
const removeEl = ref<HTMLElement | null>(null);
watch([removeTarget, removePhase], ([t]) => t && void nextTick(() => removeEl.value?.scrollIntoView({ block: "nearest" })));
/** Ask the estimate (a center without it keeps the old removal: refused when a session uses the agent). */
async function loadEstimate(a: NamedAgent) {
  const seq = ++removeSeq;
  removePhase.value = "loading";
  removeEstimate.value = null;
  try {
    const est = await namedAgentDeleteEstimate(a.id);
    if (seq !== removeSeq) return;
    removeEstimate.value = est;
    removePhase.value = est ? "ready" : "legacy";
  } catch (e) {
    if (seq !== removeSeq) return;
    removeError.value = messageOf(e);
    removePhase.value = "error";
  }
}
function openRemove(a: NamedAgent) {
  removeError.value = null;
  removeNote.value = null;
  removeResult.value = null;
  removeTarget.value = a;
  void loadEstimate(a);
}
function closeRemove() {
  removeSeq++;
  removeTarget.value = null;
}
async function remove() {
  const a = removeTarget.value;
  if (!a || !deleteCanPress(removePhase.value, removing.value)) return;
  removing.value = true;
  removeError.value = null;
  removeNote.value = null;
  try {
    if (removePhase.value === "legacy") {
      await namedAgentDelete(a.id);
    } else {
      const shown = removeEstimate.value;
      if (!shown) return;
      const r = await namedAgentDeleteConfirmed(a.id, shown);
      if (r.executed === false || !r.removed) {
        removeEstimate.value = r.estimate;
        removeNote.value = deleteDifferenceText(r.differences);
        return;
      }
      removeResult.value = deleteResultText(a.name, r);
    }
    removeSeq++;
    removeTarget.value = null;
    await load(true);
  } catch (e) {
    removeError.value = messageOf(e);
  } finally {
    removing.value = false;
  }
}
const removeNames = {
  agentName: (id: string) => rows.value.find((r) => r.id === id)?.name ?? id,
  modelLabel: (agentId: string, modelId: string) => {
    const k = rows.value.find((r) => r.id === agentId)?.kind;
    return (k ? kindModelOf(k)?.models.find((m) => m.id === modelId)?.label : null) ?? modelId;
  },
};

const modelLabel = (a: NamedAgent) => kindModelOf(a.kind)?.models.find((m) => m.id === a.defaultModelId)?.label ?? a.defaultModelId;
const menuOf = (a: NamedAgent) => [
  ...(loginSupported.value !== false && !noLoginKinds.value.includes(a.kind)
    ? [
        { label: loginId.value === a.id ? "ログインを閉じる" : loginView(a).button, icon: buttonOf(a).icon, onSelect: () => pressLogin(a) },
        { label: "確認し直す", icon: "i-lucide-shield-check", onSelect: () => void checkLogin(a) },
      ]
    : []),
  { label: "変更", icon: "i-lucide-pencil", onSelect: () => startEdit(a) },
  {
    label: "外す",
    icon: "i-lucide-trash-2",
    color: "error" as const,
    onSelect: () => openRemove(a),
  },
];
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="named-agents">
    <div class="flex items-center gap-2">
      <span class="text-sm font-medium">エージェント</span>
      <UButton
        v-if="!unsupported && !loading"
        class="ml-auto min-h-11 min-w-11"
        size="xs"
        icon="i-lucide-plus"
        label="追加"
        variant="soft"
        data-testid="named-agent-add"
        @click="wizardOpen = true"
      />
    </div>
    <p v-if="loading" class="text-cork-muted text-xs" data-testid="named-agents-loading">読み込み中…</p>
    <p v-else-if="unsupported" class="text-cork-muted text-xs" data-testid="named-agents-unsupported">この版の center は名前つきのエージェントを扱えません（center の版が古い）</p>
    <p v-else-if="loadError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agents-error">{{ loadError }}</p>
    <p v-if="!loading && !unsupported" class="text-cork-muted text-xs" data-testid="named-agents-note">ログインはエージェントごと。skill・command・過去の会話は共通</p>

    <p v-if="defaultError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agents-default-error">{{ defaultError }}</p>

    <AddAgentWizard v-if="wizardOpen" ref="wizard" v-model:open="wizardOpen" :existing="rows.map((r) => r.name)" :existing-colors="list.noColor.value ? null : rows.map((r) => r.color ?? 'indigo')" :paste="!list.legacy.value" :models="!list.noModel.value" :can-login="loginSupported !== false" @changed="onWizardChanged" />

    <ul v-if="!loading && !unsupported" class="flex flex-col gap-2" data-testid="named-agent-list">
      <li
        v-for="a in rows"
        :key="a.id"
        class="border-cork-border flex flex-col gap-1 rounded border p-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3"
        :data-testid="`named-agent-row-${a.name}`"
      >
        <template v-if="editId === a.id">
          <div class="flex min-w-0 flex-1 flex-col gap-2" data-testid="named-agent-edit">
            <UFormField label="名前">
              <UInput v-model="editName" class="w-full" data-testid="named-agent-edit-name" />
            </UFormField>
            <UFormField v-if="!list.noColor.value" label="色">
              <AgentColorPicker v-model="editColor" testid="named-agent-edit-color" />
            </UFormField>
            <UFormField v-if="modelShown(a)" label="既定のモデル">
              <AgentModelSelect
                v-model="editModel"
                :kind="kindModelOf(a.kind)"
                :loading="kindModels === undefined"
                :current="{ id: a.defaultModelId, usable: a.defaultModelUsable }"
                testid="named-agent-edit-model"
              />
            </UFormField>
            <UFormField v-else-if="list.noModel.value" label="既定のモデル">
              <p class="text-cork-muted text-xs" data-testid="named-agent-edit-model-old">center を更新すると選べます</p>
            </UFormField>
            <UFormField label="実行 file の path（任意。空なら既定）">
              <div class="flex gap-2">
                <UInput v-model="editPath" class="min-w-0 flex-1 font-mono" placeholder="既定" data-testid="named-agent-edit-path" />
                <UButton size="sm" variant="soft" label="確かめる" :loading="editChecking" :disabled="!editPath.trim()" data-testid="named-agent-edit-check" @click="editCheck(a)" />
              </div>
            </UFormField>
            <p
              v-if="editCheckResult"
              class="text-xs whitespace-pre-wrap"
              :class="editCheckResult.ok ? 'text-cork-muted' : 'text-cork-danger-text'"
              data-testid="named-agent-edit-check-result"
            >
              {{ editCheckResult.text }}
            </p>
            <p v-if="editCheckResult?.warning" class="text-cork-warning-text text-xs whitespace-pre-wrap" data-testid="named-agent-edit-check-warning">注意: {{ editCheckResult.warning }}</p>
            <p v-if="editError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agent-edit-error">{{ editError }}</p>
            <div class="flex justify-end gap-2">
              <UButton size="sm" variant="ghost" color="neutral" label="やめる" :disabled="editSaving" @click="editId = null" />
              <UButton size="sm" label="保存" :loading="editSaving" :disabled="editSaving" data-testid="named-agent-edit-save" @click="saveEdit(a)" />
            </div>
          </div>
        </template>
        <template v-else>
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span
                v-if="a.color"
                class="size-3.5 shrink-0 rounded-full"
                :style="{ backgroundColor: agentColorHex(a.color) ?? undefined }"
                :title="agentColorLabel(a.color)"
                role="img"
                :aria-label="`色: ${agentColorLabel(a.color)}`"
                data-testid="named-agent-row-color"
                :data-color="a.color"
              />
              <span class="truncate text-sm font-medium" data-testid="named-agent-row-name">{{ a.name }}</span>
              <UBadge :label="agentKindLabel(a.kind)" variant="subtle" color="neutral" size="sm" data-testid="named-agent-row-kind" />
              <UBadge v-if="a.isNewSessionDefault" label="新しい session の既定" variant="outline" color="primary" size="sm" class="whitespace-nowrap" data-testid="named-agent-row-default" />
            </div>
            <span class="text-cork-muted truncate font-mono text-xs" data-testid="named-agent-row-path">{{ agentPathLabel(a) }}</span>
            <span v-if="a.warning" class="text-cork-warning-text text-xs" data-testid="named-agent-row-warning">注意: {{ a.warning }}</span>
            <span class="text-cork-muted text-xs">
              <span v-if="noLoginKinds.includes(a.kind)" data-testid="named-agent-row-login" data-status="NO_LOGIN">ログインは bantou では扱わない</span>
              <span v-else :class="loginView(a).tone === 'ok' ? 'text-cork-muted' : loginView(a).tone === 'need' ? 'text-cork-warning-text' : ''" data-testid="named-agent-row-login" :data-status="a.loginStatus">
                <UIcon v-if="loginView(a).spinner" name="i-lucide-loader-circle" class="animate-spin align-middle" />
                <UIcon v-else-if="loginView(a).icon" :name="loginView(a).icon!" class="align-middle" :class="loginView(a).tone === 'ok' ? 'text-success' : ''" />
                {{ loginView(a).line }}
              </span>
              · <span data-testid="named-agent-row-sessions">session {{ a.sessionCount }}</span>
              <template v-if="a.defaultModelId !== undefined && !list.noModel.value && kindModels !== undefined">
                · <span :class="a.defaultModelId && a.defaultModelUsable !== false ? '' : 'text-cork-warning-text'" data-testid="named-agent-row-model">{{ a.defaultModelId ? (a.defaultModelUsable === false ? `モデル ${a.defaultModelId}（一覧に無い）` : `モデル ${modelLabel(a)}`) : "モデル未定" }}</span>
              </template>
            </span>
            <p v-if="nextStart?.id === a.id" class="text-cork-muted text-xs" data-testid="named-agent-next-start">
              次の起動から使う session: {{ nextStart.sessions.join("、") }}
            </p>
          </div>
          <div class="flex max-w-full flex-wrap items-center justify-end gap-1 self-end sm:self-center" data-testid="named-agent-row-actions">
            <UButton
              v-if="loginSupported !== false && !noLoginKinds.includes(a.kind)"
              size="xs"
              :variant="buttonOf(a).primary ? 'solid' : 'ghost'"
              :color="buttonOf(a).primary ? 'primary' : 'neutral'"
              class="min-h-11 min-w-11"
              :icon="buttonOf(a).icon"
              :label="buttonOf(a).label"
              :aria-expanded="loginId === a.id"
              data-testid="named-agent-row-login-button"
              @click="pressLogin(a)"
            />
            <UButton
              v-if="!list.noColor.value"
              size="xs"
              variant="soft"
              color="neutral"
              class="min-h-11 min-w-11"
              icon="i-lucide-star"
              label="既定にする"
              title="新しい session の既定にする"
              :disabled="a.isNewSessionDefault || defaultSaving"
              data-testid="named-agent-row-set-default"
              @click="setDefault(a.id)"
            />
            <UDropdownMenu :items="menuOf(a)" :ui="{ item: 'pointer-coarse:min-h-11 pointer-coarse:items-center' }">
              <UButton size="xs" variant="ghost" color="neutral" class="min-h-11 min-w-11" icon="i-lucide-ellipsis" aria-label="操作" data-testid="named-agent-row-menu" />
            </UDropdownMenu>
          </div>
          <p v-if="loginNote?.id === a.id" class="w-full text-xs" :class="loginNote.error ? 'text-cork-danger-text' : 'text-cork-muted'" data-testid="named-agent-login-note">{{ loginNote.text }}</p>
          <AgentLoginStep
            v-if="loginId === a.id"
            :ref="setRowStep"
            :key="`row-${a.id}`"
            :agent="a"
            :paste="!list.legacy.value"
            :direct="loginDirect"
            :attempt-id="attempts[a.id] ?? null"
            @vue:mounted="loginDirect = false"
            @started="(id: string) => onStarted(a.id, id)"
            @done="onLoginDone"
            @close="loginId = null"
          />
        </template>
      </li>
    </ul>

    <p v-if="removeResult && !removeTarget" class="text-cork-muted text-xs whitespace-pre-wrap" data-testid="named-agent-remove-result">{{ removeResult }}</p>
    <div v-if="removeTarget" ref="removeEl" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="named-agent-remove-confirm">
      <p class="text-sm">「{{ removeTarget.name }}」を外しますか</p>
      <p v-if="removePhase === 'loading'" class="text-cork-muted text-xs" data-testid="named-agent-remove-loading">影響を確かめています…</p>
      <template v-else-if="removePhase === 'ready' && removeEstimate">
        <p v-for="(l, i) in deleteConfirmLines(removeEstimate, removeNames)" :key="i" class="text-xs whitespace-pre-wrap" :class="removeEstimate.willBeUnassigned && i === deleteConfirmLines(removeEstimate, removeNames).length - 1 ? 'text-cork-warning-text' : ''" data-testid="named-agent-remove-line">{{ l }}</p>
      </template>
      <p v-if="removeNote" class="text-cork-warning-text text-xs whitespace-pre-wrap" data-testid="named-agent-remove-note">{{ removeNote }}</p>
      <p v-if="removeError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agent-remove-error">{{ removeError }}</p>
      <div class="flex justify-end gap-2">
        <UButton v-if="removePhase === 'error'" size="sm" variant="soft" color="neutral" label="もう一度確かめる" data-testid="named-agent-remove-retry" @click="openRemove(removeTarget)" />
        <UButton size="sm" variant="ghost" color="neutral" label="やめる" data-testid="named-agent-remove-cancel" @click="closeRemove" />
        <UButton size="sm" color="error" label="外す" :loading="removing" :disabled="!deleteCanPress(removePhase, removing)" data-testid="named-agent-remove-ok" @click="remove" />
      </div>
    </div>
  </div>
</template>
