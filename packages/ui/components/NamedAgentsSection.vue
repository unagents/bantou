<script setup lang="ts">
import { agentExecutableCheck, agentLoginAttemptGet, agentLoginCheck, namedAgentCreate, namedAgentDelete, namedAgentList, namedAgentUpdate, type NamedAgent } from "../api/center";
import { fetchAgents, type CenterAgent } from "../api";
import { isSchemaRejection } from "../api/session-changes-util";
import { loginActionLabel } from "../composables/agentLogin";
import { DEFAULT_AGENT } from "../composables/agentView";
import { agentKindChoices, agentKindLabel, agentPathLabel, loginLabel } from "../composables/namedAgents";

/** Named agents (the center's `namedAgents`): list, add, change and remove. Read again after every operation (no subscription). */
const props = defineProps<{ active: boolean }>();
/**
 * W77 (L-b): `left`: the section goes away (a tab switch) with these attempts still starting or waiting for a code; the
 * settings dialog cancels them if it is closed on purpose. `resumed`: one of them was opened again here.
 */
const emit = defineEmits<{ left: [attemptIds: string[]]; resumed: [attemptId: string] }>();

const rows = ref<NamedAgent[]>([]);
const loading = ref(true);
const unsupported = ref(false);
const loadError = ref<string | null>(null);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

/** `quiet`: read again without hiding the list (an open login panel under a card stays). */
async function load(quiet = false) {
  if (!quiet) loading.value = true;
  try {
    rows.value = await namedAgentList();
    // the kinds (their labels): a failed read keeps the last ones
    void fetchAgents().then((l) => (kinds.value = l)).catch(() => undefined);
    unsupported.value = false;
    loadError.value = null;
    if (loginSupported.value === null) void probeLogin();
  } catch (e) {
    // W74 (M1): a failed read keeps the rows (an open login panel under a card stays)
    if (isSchemaRejection(e)) {
      rows.value = [];
      unsupported.value = true;
    } else loadError.value = messageOf(e);
  } finally {
    loading.value = false;
  }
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
  if (rows.value.find((r) => r.id === a.id)?.login === "IN_PROGRESS" && loginId.value !== a.id) openLogin(a);
}
function onLoginDone(ok: boolean) {
  if (ok) void load(true);
}
async function checkLogin(a: NamedAgent) {
  loginNote.value = null;
  try {
    const r = await agentLoginCheck(a.id);
    loginNote.value = { id: a.id, text: `ログイン: ${loginLabel(r.login)}`, error: false };
    await load(true);
  } catch (e) {
    loginNote.value = { id: a.id, text: messageOf(e), error: true };
  }
}
/** The add form turned into the login panel of the agent just saved. */
const addedLogin = ref<NamedAgent | null>(null);

watch(
  () => props.active,
  (v) => {
    if (v) void load();
  },
  { immediate: true },
);

// --- add ---
/** The center's kinds (`agents`), read with the list. Empty (not read yet / the read failed): the kinds of the default agents in the list. */
const kinds = ref<CenterAgent[]>([]);
const kindItems = computed(() => agentKindChoices(kinds.value, rows.value));
const adding = ref(false);
const newName = ref("");
const newKind = ref<string>(DEFAULT_AGENT);
// the picked kind is always one of the choices (a center without the default kind: the first one)
watch(kindItems, (l) => {
  if (l.length && !l.some((x) => x.value === newKind.value)) newKind.value = l[0]!.value;
});
const newPath = ref("");
const checkResult = ref<{ ok: boolean; text: string; warning?: string | null } | null>(null);
const checking = ref(false);
const saving = ref(false);
const addError = ref<string | null>(null);
watch([newKind, newPath], () => (checkResult.value = null));

async function check() {
  if (!newPath.value.trim()) return;
  checking.value = true;
  try {
    const r = await agentExecutableCheck(newKind.value, newPath.value.trim());
    checkResult.value = r.ok
      ? { ok: true, text: `${r.version ?? "版は不明"}${r.resolvedPath ? `（${r.resolvedPath}）` : ""}`, warning: r.warning ?? null }
      : { ok: false, text: r.reason ?? "使えません" };
  } catch (e) {
    checkResult.value = { ok: false, text: messageOf(e) };
  } finally {
    checking.value = false;
  }
}

async function create(login = false) {
  if (!newName.value.trim() || saving.value) return;
  saving.value = true;
  addError.value = null;
  try {
    const created = await namedAgentCreate(newName.value.trim(), newKind.value, newPath.value.trim() || null);
    newName.value = "";
    newPath.value = "";
    adding.value = false;
    if (login) {
      delete attempts[created.id];
      loginAuto.value = true;
      addedLogin.value = created;
    }
    await load(true);
  } catch (e) {
    addError.value = messageOf(e);
  } finally {
    saving.value = false;
  }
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
/** R22: what "ログイン: 未確認" means (this screen has no login yet). */
const loginHelp = "この画面からのログインは未対応。今は、その agent で session を起こし、その session のログイン（ログインの印、または claude / codex の画面）でログインする";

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
  ...(loginSupported.value
    ? [
        { label: loginActionLabel(a.login), icon: "i-lucide-log-in", onSelect: () => openLogin(a) },
        { label: "ログインを確かめる", icon: "i-lucide-shield-check", onSelect: () => void checkLogin(a) },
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
        class="ml-auto"
        size="xs"
        icon="i-lucide-plus"
        label="足す"
        variant="soft"
        data-testid="named-agent-add"
        @click="adding = !adding"
      />
    </div>
    <p v-if="loading" class="text-cork-muted text-xs" data-testid="named-agents-loading">読み込み中…</p>
    <p v-else-if="unsupported" class="text-cork-muted text-xs" data-testid="named-agents-unsupported">この版の center は名前つきのエージェントを扱えません（center の版が古い）</p>
    <p v-else-if="loadError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agents-error">{{ loadError }}</p>
    <p v-if="!loading && !unsupported" class="text-cork-muted text-xs" data-testid="named-agents-note">ログインは agent ごと。skill・command・過去の会話は共通。設定（settings.json）は agent ごと</p>

    <div v-if="adding" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="named-agent-form">
      <UFormField label="名前">
        <UInput v-model="newName" class="w-full" placeholder="例: claude-work" data-testid="named-agent-name" />
      </UFormField>
      <UFormField label="種類">
        <URadioGroup v-model="newKind" :items="kindItems" value-key="value" orientation="horizontal" data-testid="named-agent-kind" />
      </UFormField>
      <UFormField label="実行 file の path（任意。空なら既定）">
        <div class="flex gap-2">
          <UInput v-model="newPath" class="min-w-0 flex-1 font-mono" placeholder="既定" data-testid="named-agent-path" />
          <UButton size="sm" variant="soft" label="確かめる" :loading="checking" :disabled="!newPath.trim()" data-testid="named-agent-check" @click="check" />
        </div>
      </UFormField>
      <p
        v-if="checkResult"
        class="text-xs whitespace-pre-wrap"
        :class="checkResult.ok ? 'text-cork-muted' : 'text-cork-danger-text'"
        data-testid="named-agent-check-result"
      >
        {{ checkResult.text }}
      </p>
      <p v-if="checkResult?.warning" class="text-cork-warning-text text-xs whitespace-pre-wrap" data-testid="named-agent-check-warning">注意: {{ checkResult.warning }}</p>
      <p v-if="addError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="named-agent-add-error">{{ addError }}</p>
      <div class="flex justify-end gap-2">
        <UButton size="sm" variant="ghost" color="neutral" label="やめる" @click="adding = false" />
        <UButton v-if="loginSupported" size="sm" variant="soft" label="保存だけ" :loading="saving" :disabled="!newName.trim()" data-testid="named-agent-save-only" @click="create(false)" />
        <UButton v-if="loginSupported" size="sm" label="保存してログイン" :loading="saving" :disabled="!newName.trim()" data-testid="named-agent-save" @click="create(true)" />
        <UButton v-else size="sm" label="保存" :loading="saving" :disabled="!newName.trim()" data-testid="named-agent-save" @click="create(false)" />
      </div>
    </div>

    <AgentLoginPanel
      v-if="addedLogin"
      :ref="setAddedPanel"
      :key="`added-${addedLogin.id}`"
      :agent-id="addedLogin.id"
      :agent-name="addedLogin.name"
      :auto-start="loginAuto"
      :attempt-id="attempts[addedLogin.id] ?? null"
      @vue:mounted="loginAuto = false"
      @started="(id: string) => onStarted(addedLogin!.id, id)"
      @done="onLoginDone"
      @close="addedLogin = null"
    />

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
              <UBadge :label="agentKindLabel(a.kind, kinds)" variant="subtle" color="neutral" size="sm" data-testid="named-agent-row-kind" />
              <UBadge v-if="a.isDefault" label="既定" variant="subtle" color="primary" size="sm" data-testid="named-agent-row-default" />
            </div>
            <span class="text-cork-muted truncate font-mono text-xs" data-testid="named-agent-row-path">{{ agentPathLabel(a) }}</span>
            <span v-if="a.warning" class="text-cork-warning-text text-xs" data-testid="named-agent-row-warning">注意: {{ a.warning }}</span>
            <span class="text-cork-muted text-xs">
              <span data-testid="named-agent-row-login" :title="a.login === 'OK' || (!a.isDefault && loginSupported) ? undefined : loginHelp">ログイン: {{ loginLabel(a.login) }}</span>
              · <span data-testid="named-agent-row-sessions">session {{ a.sessionCount }}</span>
            </span>
            <p v-if="nextStart?.id === a.id" class="text-cork-muted text-xs" data-testid="named-agent-next-start">
              次の起動から使う session: {{ nextStart.sessions.join("、") }}
            </p>
          </div>
          <div class="flex items-center gap-1 self-end sm:self-center" data-testid="named-agent-row-actions">
            <!-- L4: a named agent not logged in yet gets the login button on the card itself (not only in the menu) -->
            <UButton v-if="!a.isDefault && loginSupported && (a.login === 'NONE' || a.login === 'UNKNOWN') && loginId !== a.id" size="xs" variant="soft" icon="i-lucide-log-in" label="ログイン" data-testid="named-agent-row-login-button" @click="openLogin(a)" />
            <!-- W74 (M1): a login going on (another panel, or this one before a tab switch) is opened again: start hands back the running attempt (same URL) -->
            <UButton v-if="!a.isDefault && loginSupported && a.login === 'IN_PROGRESS' && loginId !== a.id" size="xs" variant="soft" icon="i-lucide-log-in" label="ログイン中（続きを開く）" data-testid="named-agent-row-login-resume" @click="resumeLogin(a)" />
            <UDropdownMenu v-if="!a.isDefault" :items="menuOf(a)">
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-ellipsis" aria-label="操作" data-testid="named-agent-row-menu" />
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
