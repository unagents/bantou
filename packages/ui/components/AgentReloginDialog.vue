<script setup lang="ts">
// W67 (L6): a named agent's session asks for a login. When the center has the agentLogin API, log the agent in (its
// own home, AgentLoginPanel) and then restart its sessions that wait for a login; otherwise (an older center) the
// session's re-login as before (LoginDialog: /login in the session's terminal).
import { agentLoginAttemptGet, refreshSessions, sessionRestart } from "../api";
import { namedAgentList, type NamedAgent } from "../api/center";
import { isSchemaRejection } from "../api/session-changes-util";
import { namedAgentOf } from "../composables/agentView";
import type { CenterAuthState } from "../types";
import AgentLoginPanel from "./AgentLoginPanel.vue";
import LoginDialog from "./LoginDialog.vue";

type Row = { name: string; agent?: string | null; agentId?: string; agentName?: string; auth?: CenterAuthState | null };
const props = defineProps<{ session: string; auth: CenterAuthState | null; loginError?: string | null; rows: Row[] }>();
const emit = defineEmits<{ done: [name: string] }>();
const open = defineModel<boolean>("open", { required: true });

const liveRow = computed(() => props.rows.find((r) => r.name === props.session));
/**
 * W77 (M-A): the session's row as it was when the dialog opened. The session may leave the list for a moment (restarting,
 * renamed, the list read again); the dialog and its login stay as they are, not made again.
 */
const kept = ref<Row | undefined>(liveRow.value);
watch(liveRow, (r) => {
  if (r) kept.value = r;
});
const row = computed(() => kept.value);
/** The agent as the center lists it (null: not read). */
const agentRow = ref<NamedAgent | null>(null);
const agentName = computed(() => agentRow.value?.name ?? namedAgentOf(row.value as never));
/** W77 (M-A): the dialog opened by the user starts one login; a panel made again only reads that attempt again. */
const attemptId = ref<string | null>(null);
/** The one automatic start of this opening is used once the panel is mounted (a failed start is not tried again by itself). */
const autoUsed = ref(false);
/** null: not known yet; true: the agent's login; false: the session's re-login (an agent on the terminal's login, or an older center). */
const useAgent = ref<boolean | null>(null);
onMounted(async () => {
  const id = row.value?.agentId;
  if (!id) return (useAgent.value = false);
  // The login is renewed where the session reads it: an agent that has its own login there, one on the terminal's login as before (0.1.111)
  agentRow.value = (await namedAgentList().catch(() => [] as NamedAgent[])).find((a) => a.id === id) ?? null;
  if (agentRow.value ? agentRow.value.loginHome === "TERMINAL" : id === (row.value?.agent ?? "claude")) return (useAgent.value = false);
  try {
    await agentLoginAttemptGet("probe");
    useAgent.value = true;
  } catch (e) {
    useAgent.value = !isSchemaRejection(e);
  }
});

const restartErrors = ref<{ name: string; reason: string }[]>([]);
const restarted = ref<string[]>([]);
const retrying = ref(false);
/** W74 (M2): the list could not be read after the login; nothing was restarted. */
const listUnreachable = ref(false);
/** W74 (M1): closing the dialog on purpose (×・Esc・background) cancels a login still waiting for a code. */
const panel = ref<{ cancelPending: () => void } | null>(null);
// W75: from the modal's own close (× / Esc / outside), before the content goes away; a watcher on `open` ran too late.
function onModalOpen(v: boolean) {
  if (!v) panel.value?.cancelPending();
  open.value = v;
}
/**
 * W73 (L3): restart, after reading the list again, only the sessions of this agent that still wait for a login (the
 * opened one too). One that no longer waits was restarted by another screen (the same login open on desktop and web).
 */
async function restartWaiting(only?: string[]) {
  const id = row.value?.agentId;
  const list = await refreshSessions();
  // W74 (M2): an unreachable read hands back the previous list; do not restart from it (one may already be working)
  listUnreachable.value = list.reachable === false;
  if (listUnreachable.value) return;
  const targets = list.sessions.filter((r) => r.agentId === id && r.auth === "login_required" && (!only || only.includes(r.name))).map((r) => r.name);
  restartErrors.value = [];
  for (const name of targets) {
    try {
      await sessionRestart(name);
      restarted.value.push(name);
    } catch (e) {
      restartErrors.value.push({ name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  if (restarted.value.length) emit("done", props.session);
  if (!restartErrors.value.length) open.value = false;
}
async function onDone(ok: boolean) {
  if (!ok) return;
  await restartWaiting();
}
/** Again only the sessions that failed (and still wait for a login). */
async function retryRestart() {
  retrying.value = true;
  try {
    await restartWaiting(listUnreachable.value ? undefined : restartErrors.value.map((e) => e.name));
  } finally {
    retrying.value = false;
  }
}
</script>

<template>
  <LoginDialog v-if="useAgent === false" v-model:open="open" :session="session" :auth="auth" :login-error="loginError ?? null" @done="(n) => emit('done', n)" />
  <UModal v-else-if="useAgent" :open="open" :title="`agent『${agentName}』のログイン`" :ui="{ content: 'max-w-lg' }" @update:open="onModalOpen">
    <template #body>
      <div class="flex flex-col gap-3" data-testid="agent-relogin-dialog">
        <p class="text-sm" data-testid="agent-relogin-note">この agent を使う session は、ログインの後に起こし直される</p>
        <AgentLoginPanel
          ref="panel"
          :agent-id="row!.agentId!"
          :agent-name="agentName!"
          :auto-start="!autoUsed"
          :attempt-id="attemptId"
          @vue:mounted="autoUsed = true"
          @started="(id) => (attemptId = id)"
          @done="onDone"
          @close="open = false"
        />
        <ul v-if="restartErrors.length" class="text-cork-danger-text text-sm" data-testid="agent-relogin-restart-errors">
          <li v-for="e in restartErrors" :key="e.name">{{ e.name }} を起こし直せなかった: {{ e.reason }}</li>
        </ul>
        <p v-if="listUnreachable" class="text-cork-danger-text text-sm" data-testid="agent-relogin-list-unreachable">session の一覧を読めなかった。ログインは済んでいる。「やり直す」で起こし直す</p>
        <div v-if="restartErrors.length || listUnreachable">
          <UButton size="sm" variant="soft" :loading="retrying" data-testid="agent-relogin-restart-retry" @click="retryRestart">やり直す</UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
