<script setup lang="ts">
// W67 (L6): a named agent's session asks for a login. When the center has the agentLogin API, log the agent in (its
// own home, AgentLoginPanel) and then restart its sessions that wait for a login; otherwise (an older center) the
// session's re-login as before (LoginDialog: /login in the session's terminal).
import { agentLoginAttemptGet, sessionRestart } from "../api";
import { isSchemaRejection } from "../api/session-changes-util";
import { namedAgentOf } from "../composables/agentView";
import type { CenterAuthState } from "../types";
import AgentLoginPanel from "./AgentLoginPanel.vue";
import LoginDialog from "./LoginDialog.vue";

type Row = { name: string; agent?: string | null; agentId?: string; agentName?: string; auth?: CenterAuthState | null };
const props = defineProps<{ session: string; auth: CenterAuthState | null; loginError?: string | null; rows: Row[] }>();
const emit = defineEmits<{ done: [name: string] }>();
const open = defineModel<boolean>("open", { required: true });

const row = computed(() => props.rows.find((r) => r.name === props.session));
const agentName = computed(() => namedAgentOf(row.value as never));
/** null: not known yet; true: the agent's login; false: the session's re-login (a default agent or an older center). */
const useAgent = ref<boolean | null>(null);
onMounted(async () => {
  if (!agentName.value || !row.value?.agentId) return (useAgent.value = false);
  try {
    await agentLoginAttemptGet("probe");
    useAgent.value = true;
  } catch (e) {
    useAgent.value = !isSchemaRejection(e);
  }
});

const restartErrors = ref<{ name: string; reason: string }[]>([]);
const restarted = ref<string[]>([]);
async function onDone(ok: boolean) {
  if (!ok) return;
  const id = row.value?.agentId;
  // only the sessions that wait for a login (a working session is never LOGIN_REQUIRED): no confirmation
  const targets = [props.session, ...props.rows.filter((r) => r.name !== props.session && r.agentId === id && r.auth === "login_required").map((r) => r.name)];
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
</script>

<template>
  <LoginDialog v-if="useAgent === false" v-model:open="open" :session="session" :auth="auth" :login-error="loginError ?? null" @done="(n) => emit('done', n)" />
  <UModal v-else-if="useAgent" v-model:open="open" :title="`agent『${agentName}』のログイン`" :ui="{ content: 'max-w-lg' }">
    <template #body>
      <div class="flex flex-col gap-3" data-testid="agent-relogin-dialog">
        <p class="text-sm" data-testid="agent-relogin-note">この agent を使う session は、ログインの後に起こし直される</p>
        <AgentLoginPanel :agent-id="row!.agentId!" :agent-name="agentName!" @done="onDone" @close="open = false" />
        <ul v-if="restartErrors.length" class="text-cork-danger-text text-sm" data-testid="agent-relogin-restart-errors">
          <li v-for="e in restartErrors" :key="e.name">{{ e.name }} を起こし直せなかった: {{ e.reason }}</li>
        </ul>
      </div>
    </template>
  </UModal>
</template>
