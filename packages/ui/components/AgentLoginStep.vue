<script setup lang="ts">
// U2 (named-agents A.8・A.9): an agent's login, in the settings list and in the add wizard: the browser login or a pasted credential.
import { refreshSessions, sessionRestart } from "../api";
import { agentCredentialSubmit, type NamedAgent } from "../api/center";
import { credentialHelp, credentialValue, inheritedNotes, pastedOverBrowserNote, runningOf, sessionsAfterLogin } from "../composables/agentLoginStep";

const props = withDefaults(
  defineProps<{
    agent: NamedAgent;
    /** The center takes a pasted credential (false: an older one — only the browser login, started at once as before). */
    paste?: boolean;
    /** The user asked for the browser login itself (「続きを開く」, an older center): start it without asking how. */
    direct?: boolean;
    /** The attempt this step's parent started before (the step made again): read it again, start nothing. */
    attemptId?: string | null;
    /** It has its own 「閉じる」 (the wizard has one already). */
    closable?: boolean;
  }>(),
  { paste: true, direct: false, attemptId: null, closable: true },
);
const emit = defineEmits<{ done: [ok: boolean]; close: []; started: [attemptId: string] }>();

type Method = "browser" | "paste";
/** The agent as it was when the step opened: the notes are about the login before this one (the list changes it after a success). */
const before = { kind: props.agent.kind, loginHome: props.agent.loginHome, loginMethod: props.agent.loginMethod };
const method = ref<Method | null>(props.direct || props.attemptId ? "browser" : null);
/** The browser login was opened once: kept (its URL too) while the paste is looked at. */
const browserOpened = ref(method.value === "browser");
const panel = ref<{ cancelPending: (all?: boolean) => Promise<void>; pendingId: () => string | null } | null>(null);
const succeeded = ref<Method | null>(null);

const CHOICES: { value: Method; label: string; icon: string }[] = [
  { value: "browser", label: "ブラウザでログイン", icon: "i-lucide-globe" },
  { value: "paste", label: "クレデンシャルを貼る", icon: "i-lucide-key-round" },
];
/** In a long list the step opens, and its answers come, below what is seen: brought into view. */
const root = ref<HTMLElement | null>(null);
const toView = () => void nextTick(() => root.value?.scrollIntoView({ block: "nearest" }));
onMounted(toView);
const choices = computed(() => CHOICES.filter((c) => props.paste || c.value === "browser"));
function choose(m: Method) {
  method.value = m;
  error.value = null;
  if (m === "browser") browserOpened.value = true;
  else secret.value = "";
}

// --- the sessions that run with the login before this one ---
const running = ref<string[]>([]);
onMounted(async () => {
  if (before.loginHome !== "TERMINAL" || before.kind !== "codex") return;
  const l = await refreshSessions();
  if (l.reachable) running.value = runningOf(l.sessions, props.agent.id).map((s) => s.name);
});
const notes = computed(() => inheritedNotes(before, running.value));

// --- paste: the value is only in the field; it leaves it when it is sent, whatever the answer is ---
const secret = ref("");
const sending = ref(false);
const error = ref<string | null>(null);
/** What the center tells along with a success (e.g. the plan's limit is reached, the token itself is good). */
const doneNote = ref<string | null>(null);
async function submitPaste() {
  if (sending.value) return;
  const value = credentialValue(secret.value);
  secret.value = "";
  if (!value) return;
  sending.value = true;
  error.value = null;
  // a browser login still waiting would finish later and take over what is pasted now
  await panel.value?.cancelPending(true);
  const r = await agentCredentialSubmit(props.agent.id, value);
  sending.value = false;
  if (r.ok) {
    doneNote.value = r.reason;
    finish("paste");
  } else error.value = r.reason ?? "理由は分からない";
}
onBeforeUnmount(() => (secret.value = ""));

// --- after a success ---
const now = ref<string[]>([]);
const later = ref<string[]>([]);
/** The agent cannot tell whether work is left in the background (codex). */
const backgroundUnknown = ref(false);
/** The session list could not be read: the note is told without names. */
const listUnknown = ref(false);
async function readSessions() {
  const l = await refreshSessions();
  listUnknown.value = !l.reachable;
  const s = l.reachable ? sessionsAfterLogin(l.sessions, props.agent.id) : { now: [], later: [] };
  now.value = s.now.map((x) => x.name);
  later.value = s.later.map((x) => x.name);
  backgroundUnknown.value = s.now.some((x) => x.backgroundKnown === false);
}
function finish(m: Method) {
  succeeded.value = m;
  emit("done", true);
  void readSessions();
}
function onBrowserDone(ok: boolean) {
  if (ok) finish("browser");
  else emit("done", false);
}
const restarting = ref(false);
const restarted = ref<string[]>([]);
const restartErrors = ref<{ name: string; reason: string }[]>([]);
async function restartNow() {
  if (restarting.value) return;
  restarting.value = true;
  restartErrors.value = [];
  const asked = new Set(now.value);
  try {
    await readSessions(); // one of them may have got work since
    for (const name of now.value.filter((n) => asked.has(n))) {
      try {
        await sessionRestart(name);
        restarted.value.push(name);
      } catch (e) {
        restartErrors.value.push({ name, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    now.value = now.value.filter((n) => !restarted.value.includes(n));
  } finally {
    restarting.value = false;
  }
}

watch([method, sending, error, succeeded, () => now.value.length + later.value.length], toView);

defineExpose({
  cancelPending: () => void panel.value?.cancelPending(),
  pendingId: () => panel.value?.pendingId() ?? null,
});
</script>

<template>
  <div ref="root" class="border-cork-border flex w-full min-w-0 flex-col gap-2 rounded border p-2" data-testid="agent-login-step" :data-method="method ?? ''">
    <span class="min-w-0 truncate text-sm font-medium">「{{ agent.name }}」のログイン</span>
    <template v-if="!succeeded">
      <div v-if="notes.length" class="text-cork-muted flex flex-col gap-1 text-xs" data-testid="agent-login-inherited">
        <p v-for="n in notes" :key="n">{{ n }}</p>
      </div>
      <div v-if="paste || !method" class="grid gap-2 sm:grid-cols-2" data-testid="agent-login-methods">
        <button
          v-for="c in choices"
          :key="c.value"
          type="button"
          class="border-cork-border flex min-h-11 items-center gap-2 rounded border p-2 text-left text-sm disabled:opacity-60"
          :class="method === c.value ? 'border-primary bg-cork-surface' : ''"
          :aria-pressed="method === c.value"
          :disabled="sending"
          :data-testid="`agent-login-method-${c.value}`"
          @click="choose(c.value)"
        >
          <UIcon :name="c.icon" class="size-4 shrink-0" />
          <span>{{ c.label }}</span>
        </button>
      </div>
    </template>

    <AgentLoginPanel
      v-if="browserOpened && succeeded !== 'paste'"
      v-show="method === 'browser'"
      ref="panel"
      embedded
      :closable="closable"
      :agent-id="agent.id"
      :agent-name="agent.name"
      :auto-start="!attemptId"
      :attempt-id="attemptId"
      @started="(id: string) => emit('started', id)"
      @done="onBrowserDone"
      @close="emit('close')"
    />

    <form v-if="method === 'paste' && !succeeded" class="flex min-w-0 flex-col gap-2" autocomplete="off" data-testid="agent-credential" @submit.prevent="submitPaste">
      <div class="text-cork-muted flex flex-col gap-1 text-xs" data-testid="agent-credential-help">
        <p v-for="h in credentialHelp(agent.kind)" :key="h">{{ h }}</p>
      </div>
      <div class="flex min-w-0 flex-wrap justify-end gap-2">
        <UInput
          v-model="secret"
          type="password"
          class="min-w-32 flex-1 font-mono"
          placeholder="ここに貼る"
          aria-label="クレデンシャル"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          :disabled="sending"
          data-testid="agent-credential-input"
        />
        <UButton type="submit" icon="i-lucide-check" label="確かめて保存" :loading="sending" :disabled="sending || !secret.trim()" data-testid="agent-credential-submit" />
      </div>
      <p v-if="sending" class="text-cork-muted text-xs" role="status" data-testid="agent-credential-checking">確かめている…（30 秒ほどかかる事がある）</p>
      <p v-if="error" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" role="alert" data-testid="agent-credential-error">ログインできなかった: {{ error }}</p>
    </form>

    <template v-if="succeeded">
      <p v-if="succeeded === 'paste'" class="text-cork-muted text-xs" data-testid="agent-credential-done">ログインできた</p>
      <p v-if="doneNote" class="text-cork-muted text-xs break-words" data-testid="agent-credential-note">{{ doneNote }}</p>
      <p v-if="succeeded === 'paste' && pastedOverBrowserNote(before)" class="text-cork-muted text-xs" data-testid="agent-credential-over-browser">{{ pastedOverBrowserNote(before) }}</p>
      <div v-if="now.length || later.length || listUnknown" class="flex flex-col gap-2 text-xs" data-testid="agent-login-after">
        <p>動いている session{{ listUnknown ? "" : `（${[...now, ...later].join("、")}）` }}は、起こし直すまで今のログインのまま</p>
        <p v-if="later.length" class="text-cork-muted" data-testid="agent-login-after-later">作業中・返答待ちの session は、終わってから起こし直す: {{ later.join("、") }}</p>
        <div v-if="now.length" class="flex flex-wrap items-center gap-2">
          <UButton size="sm" variant="soft" icon="i-lucide-rotate-cw" label="今すぐ起こし直す" :loading="restarting" data-testid="agent-login-restart" @click="restartNow" />
          <span class="text-cork-muted min-w-0 flex-1">会話は続く{{ backgroundUnknown ? "。裏で動いている作業が在れば止まる" : "" }}</span>
        </div>
      </div>
      <p v-if="restarted.length" class="text-cork-muted text-xs" data-testid="agent-login-restarted">起こし直した: {{ restarted.join("、") }}</p>
      <p v-for="e in restartErrors" :key="e.name" class="text-cork-danger-text text-xs break-words" data-testid="agent-login-restart-error">{{ e.name }} を起こし直せなかった: {{ e.reason }}</p>
      <div v-if="closable" class="flex justify-end">
        <UButton size="sm" variant="ghost" color="neutral" label="閉じる" data-testid="agent-login-close" @click="emit('close')" />
      </div>
    </template>
  </div>
</template>
