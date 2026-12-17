<script setup lang="ts">
import { agentExecutableCheck, agentLoginAttemptGet, agentLoginCheck, namedAgentDelete, namedAgentUpdate, type NamedAgent, type NamedAgentKind } from "../api/center";
import { isSchemaRejection } from "../api/session-changes-util";
import { useAgentList } from "../composables/agentList";
import { agentKindLabel, agentPathLabel, loginLabel, loginView } from "../composables/namedAgents";

/** Named agents (the center's `namedAgents`): list, add, change and remove. Read again after every operation (no subscription). */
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

/** `quiet`: read again without hiding the list (an open login panel under a card stays). A change also arrives by `namedAgentChanged`. */
async function load(quiet = false) {
  await list.reload(quiet);
  if (loginSupported.value === null && list.state.value.kind !== "old") void probeLogin();
}
// --- login (L4) ---
/** null: not known yet; false: an old center without the agentLogin API (no login buttons). */
const loginSupported = ref<boolean | null>(null);
async function probeLogin() {
  try {
    await agentLoginAttemptGet("probe");
    loginSupported.value = true;
  } catch (e) {
    loginSupported.value = !isSchemaRejection(e);
  }
}
/** The agent whose login panel is open (under its card, or in place of the add form). */
const loginId = ref<string | null>(null);
const loginNote = ref<{ id: string; text: string; error: boolean } | null>(null);
/** The open row panel (W74 M1): closing it on purpose cancels a login still waiting for a code. */
type Panel = { cancelPending: () => void; pendingId: () => string | null };
const rowPanel = ref<Panel | null>(null);
function setRowPanel(el: unknown) {
  rowPanel.value = (el as Panel | null) ?? null;
}
/** The panel under the add form (after 保存してログイン). */
const addedPanel = ref<Panel | null>(null);
function setAddedPanel(el: unknown) {
  addedPanel.value = (el as Panel | null) ?? null;
}
/**
 * W77 (M-A): a panel starts a login by itself only right after the user's action (「ログイン」「ログインし直す」「続きを開く」
 * 「保存してログイン」); used once when the panel mounts. A panel made again (the list read again) only reads the attempt
 * this section started for that agent.
 */
const loginAuto = ref(false);
const attempts = reactive<Record<string, string>>({});
function onStarted(id: string, attemptId: string) {
  attempts[id] = attemptId;
  emit("resumed", attemptId);
}
onBeforeUnmount(() => {
  const ids = [rowPanel.value?.pendingId(), addedPanel.value?.pendingId()].filter((x): x is string => !!x);
  if (ids.length) emit("left", ids);
});
/** W75: the settings dialog was closed on purpose (× / Esc): cancel a login still starting or waiting for a code. */
function cancelPending() {
  rowPanel.value?.cancelPending();
  addedPanel.value?.cancelPending();
}
defineExpose({ cancelPending });
function openLogin(a: { id: string }) {
  loginNote.value = null;
  if (loginId.value === a.id) rowPanel.value?.cancelPending();
  else {
    delete attempts[a.id];
    loginAuto.value = true;
  }
  loginId.value = loginId.value === a.id ? null : a.id;
}
/**
 * W77 (L-a): 「ログイン中（続きを開く）」 reads the list again first. Still IN_PROGRESS: open it (start hands back the
 * running attempt). Not any more (the list was old): only the list shows the new state; no new login starts.
 */
async function resumeLogin(a: { id: string }) {
  await load(true);
  if (rows.value.find((r) => r.id === a.id)?.loginStatus === "IN_PROGRESS" && loginId.value !== a.id) openLogin(a);
}
function onLoginDone(ok: boolean) {
  if (ok) void load(true);
}
async function checkLogin(a: NamedAgent) {
  loginNote.value = null;
  try {
    const r = await agentLoginCheck(a.id);
    loginNote.value = { id: a.id, text: `ログイン: ${loginView(r).text}`, error: false };
    await load(true);
  } catch (e) {
    loginNote.value = { id: a.id, text: messageOf(e), error: true };
  }
}
/** The add form turned into the login panel of the agent just saved. */
const addedLogin = ref<NamedAgent | null>(null);

let started = false;
watch(
  () => props.active,
  (v) => {
    if (!v) return;
    if (started) return void load(true);
    started = true;
    void list.start().then(() => {
      if (loginSupported.value === null && list.state.value.kind !== "old") void probeLogin();
    });
  },
  { immediate: true },
);

// --- add (the wizard; the same as the first run's) ---
const wizardOpen = ref(false);
function onWizardChanged() {
  void load(true);
}

// --- change ---
const editId = ref<string | null>(null);
const editName = ref("");
const editPath = ref("");
const editError = ref<string | null>(null);
const editSaving = ref(false);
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
    const r = await agentExecutableCheck(a.kind as NamedAgentKind, editPath.value.trim());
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
  editPath.value = a.path ?? "";
  editError.value = null;
}
async function saveEdit(a: NamedAgent) {
  editSaving.value = true;
  editError.value = null;
  try {
    const path = editPath.value.trim();
    const pathChanged = path !== (a.path ?? "");
    const res = await namedAgentUpdate(a.id, {
      ...(editName.value.trim() !== a.name ? { name: editName.value.trim() } : {}),
      ...(pathChanged ? (path ? { path } : { clearPath: true }) : {}),
    });
    nextStart.value = pathChanged && res.sessions.length ? { id: a.id, sessions: res.sessions } : null;
    editId.value = null;
    await load(true);
  } catch (e) {
    editError.value = messageOf(e);
  } finally {
    editSaving.value = false;
  }
}

// --- remove ---
const removeTarget = ref<NamedAgent | null>(null);
const removeError = ref<string | null>(null);
const removing = ref(false);
async function remove() {
  const a = removeTarget.value;
  if (!a) return;
  removing.value = true;
  removeError.value = null;
  try {
    await namedAgentDelete(a.id);
    removeTarget.value = null;
    await load(true);
  } catch (e) {
    removeError.value = messageOf(e);
  } finally {
    removing.value = false;
  }
}

const menuOf = (a: NamedAgent) => [
  ...(loginSupported.value !== false
    ? [
        { label: loginView(a).button, icon: "i-lucide-log-in", onSelect: () => (a.loginStatus === "IN_PROGRESS" ? void resumeLogin(a) : openLogin(a)) },
        { label: "確認し直す", icon: "i-lucide-shield-check", onSelect: () => void checkLogin(a) },
      ]
    : []),
  { label: "変更", icon: "i-lucide-pencil", onSelect: () => startEdit(a) },
  {
    label: "外す",
    icon: "i-lucide-trash-2",
    color: "error" as const,
    onSelect: () => {
      removeError.value = null;
      removeTarget.value = a;
    },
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
    <p v-if="!loading && !unsupported" class="text-cork-muted text-xs" data-testid="named-agents-note">ログインは agent ごと。どの agent も同じに使える。skill・command・過去の会話は共通</p>

    <AddAgentWizard v-if="wizardOpen" v-model:open="wizardOpen" :existing="rows.map((r) => r.name)" @changed="onWizardChanged" />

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
              <UButton size="sm" variant="ghost" color="neutral" label="やめる" @click="editId = null" />
              <UButton size="sm" label="保存" :loading="editSaving" data-testid="named-agent-edit-save" @click="saveEdit(a)" />
            </div>
          </div>
        </template>
        <template v-else>
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <div class="flex items-center gap-2">
              <span class="truncate text-sm font-medium" data-testid="named-agent-row-name">{{ a.name }}</span>
              <UBadge :label="agentKindLabel(a.kind)" variant="subtle" color="neutral" size="sm" data-testid="named-agent-row-kind" />
            </div>
            <span class="text-cork-muted truncate font-mono text-xs" data-testid="named-agent-row-path">{{ agentPathLabel(a) }}</span>
            <span v-if="a.warning" class="text-cork-warning-text text-xs" data-testid="named-agent-row-warning">注意: {{ a.warning }}</span>
            <span class="text-cork-muted text-xs">
              <span :class="loginView(a).tone === 'ok' ? 'text-cork-muted' : loginView(a).tone === 'need' ? 'text-cork-warning-text' : ''" data-testid="named-agent-row-login" :data-status="a.loginStatus">
                <UIcon v-if="loginView(a).spinner" name="i-lucide-loader-circle" class="animate-spin align-middle" />
                {{ loginView(a).text }}<template v-if="loginView(a).reason">（{{ loginView(a).reason }}）</template>
              </span>
              · <span data-testid="named-agent-row-sessions">session {{ a.sessionCount }}</span>
            </span>
            <p v-if="nextStart?.id === a.id" class="text-cork-muted text-xs" data-testid="named-agent-next-start">
              次の起動から使う session: {{ nextStart.sessions.join("、") }}
            </p>
          </div>
          <div class="flex items-center gap-1 self-end sm:self-center" data-testid="named-agent-row-actions">
            <UButton
              v-if="loginSupported !== false && loginId !== a.id"
              size="xs"
              :variant="loginView(a).primary ? 'solid' : 'ghost'"
              :color="loginView(a).primary ? 'primary' : 'neutral'"
              class="min-h-11 min-w-11"
              icon="i-lucide-log-in"
              :label="loginView(a).button"
              data-testid="named-agent-row-login-button"
              @click="a.loginStatus === 'IN_PROGRESS' ? resumeLogin(a) : openLogin(a)"
            />
            <UDropdownMenu :items="menuOf(a)">
              <UButton size="xs" variant="ghost" color="neutral" class="min-h-11 min-w-11" icon="i-lucide-ellipsis" aria-label="操作" data-testid="named-agent-row-menu" />
            </UDropdownMenu>
          </div>
          <p v-if="loginNote?.id === a.id" class="w-full text-xs" :class="loginNote.error ? 'text-cork-danger-text' : 'text-cork-muted'" data-testid="named-agent-login-note">{{ loginNote.text }}</p>
          <AgentLoginPanel
            v-if="loginId === a.id"
            :ref="setRowPanel"
            :key="`row-${a.id}`"
            :agent-id="a.id"
            :agent-name="a.name"
            :auto-start="loginAuto"
            :attempt-id="attempts[a.id] ?? null"
            @vue:mounted="loginAuto = false"
            @started="(id: string) => onStarted(a.id, id)"
            @done="onLoginDone"
            @close="loginId = null"
          />
        </template>
      </li>
    </ul>

    <div v-if="removeTarget" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="named-agent-remove-confirm">
      <p class="text-sm">「{{ removeTarget.name }}」を外しますか</p>
      <p v-if="removeError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agent-remove-error">{{ removeError }}</p>
      <div class="flex justify-end gap-2">
        <UButton size="sm" variant="ghost" color="neutral" label="やめる" @click="removeTarget = null" />
        <UButton size="sm" color="error" label="外す" :loading="removing" data-testid="named-agent-remove-ok" @click="remove" />
      </div>
    </div>
  </div>
</template>
