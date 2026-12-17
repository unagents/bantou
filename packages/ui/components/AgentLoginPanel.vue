<script setup lang="ts">
import { agentLoginAttemptGet, agentLoginCancel, agentLoginStart, agentLoginSubmitCode, openExternalUrl, type AgentLoginAttempt } from "../api/center";
import { loginFinished, loginStateText, pollInterval, remainingText, shouldPoll } from "../composables/agentLogin";

/** A named agent's login on the screen (L4): start, poll every 1.5 s, the URL and code, cancel, retry. The URL and code never leave the screen. */
/**
 * W77 (M-A): `autoStart` starts a login on mount; only a user's action passes it (the parent clears it once the attempt is
 * known, see `started`). `attemptId` takes over an attempt this panel's parent started before (the panel made again):
 * its state is read again, never a new start. With neither, nothing starts until 「やり直す」.
 */
const props = withDefaults(
  defineProps<{
    agentId: string;
    agentName: string;
    autoStart?: boolean;
    attemptId?: string | null;
    /** Inside the login step (it has the frame and the title). */
    embedded?: boolean;
    /** It has its own 「閉じる」 (false: what it is in has one). */
    closable?: boolean;
  }>(),
  { autoStart: false, attemptId: null, embedded: false, closable: true },
);
const emit = defineEmits<{ done: [ok: boolean]; close: []; started: [attemptId: string] }>();

const attempt = ref<AgentLoginAttempt | null>(null);
const error = ref<string | null>(null);
const code = ref("");
const busy = ref(false);
const copied = ref<string | null>(null);
const now = ref(Date.now());
let open = true;
/** W73 (L5): when the last start was asked. The center takes one start per agent in 10 s: 「やり直す」 waits that out on the screen. */
const RETRY_GAP_MS = 10_000;
const startedAt = ref<number | null>(null);
const showRetry = computed(() => (finished.value && state.value !== "SUCCEEDED") || (!attempt.value && !!error.value) || (lost.value && !attempt.value) || (state.value === "WAITING_CODE" && !attempt.value?.loginUrl));
/** W74 (L3): never more than 10 s, even if the clock jumped back. */
const retryWait = computed(() => (startedAt.value === null ? 0 : Math.min(RETRY_GAP_MS / 1000, Math.max(0, Math.ceil((startedAt.value + RETRY_GAP_MS - now.value) / 1000)))));
/** Polls failing in a row (M2): 3 or more shows "center に繋がらない". */
const pollFailures = ref(0);
/** The attempt came back null (expired, or the center restarted): polling stops and only "やり直す" is offered. */
const lost = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;
let clock: ReturnType<typeof setInterval> | null = null;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!shouldPoll(attempt.value, open)) return;
  timer = setTimeout(poll, pollInterval(typeof document !== "undefined" && document.hidden));
}
async function poll() {
  const a = attempt.value;
  if (!a || !open) return;
  try {
    const next = await agentLoginAttemptGet(a.attemptId);
    if (!open) return;
    pollFailures.value = 0;
    if (!next) {
      lost.value = true;
      attempt.value = null; // drop the URL and code; polling stops
      return;
    }
    set(next);
  } catch {
    // keep polling; the error itself may hold the URL, so it is not shown or logged
    if (!open) return;
    pollFailures.value++;
  }
  schedule();
}
function set(a: AgentLoginAttempt) {
  const was = attempt.value?.state;
  attempt.value = a;
  if (loginFinished(a.state) && was !== a.state) emit("done", a.state === "SUCCEEDED");
}

async function start() {
  busy.value = true;
  error.value = null;
  code.value = "";
  lost.value = false;
  pollFailures.value = 0;
  try {
    const cur = attempt.value;
    if (cur && !loginFinished(cur.state)) await agentLoginCancel(cur.attemptId).catch(() => null);
    const next = await agentLoginStart(props.agentId);
    // W74 (L2): the 10 s count starts only when a start went through (a refused start does not restart it)
    startedAt.value = Date.now();
    now.value = startedAt.value;
    set(next);
    emit("started", next.attemptId);
  } catch (e) {
    error.value = messageOf(e);
  } finally {
    busy.value = false;
  }
  schedule();
}
async function submit() {
  const a = attempt.value;
  if (!a || busy.value || !code.value.trim()) return;
  busy.value = true;
  error.value = null;
  try {
    set(await agentLoginSubmitCode(a.attemptId, code.value.trim()));
    code.value = "";
  } catch (e) {
    error.value = messageOf(e);
  } finally {
    busy.value = false;
  }
  schedule();
}
async function cancel() {
  const a = attempt.value;
  if (!a || loginFinished(a.state)) return emit("close");
  busy.value = true;
  try {
    set(await agentLoginCancel(a.attemptId));
  } catch (e) {
    error.value = messageOf(e);
  } finally {
    busy.value = false;
  }
  schedule();
}
/**
 * W74 (M1): the user closed the login on purpose (the card's 「ログイン」 again, the dialog's ×・Esc・background).
 * An attempt still starting, or waiting for a claude code, is cancelled; codex's WAITING_DEVICE and VERIFYING are left to finish.
 * `all`: codex's WAITING_DEVICE too (a credential is pasted instead).
 */
async function cancelPending(all = false): Promise<void> {
  const a = attempt.value;
  if (!a || !(a.state === "STARTING" || a.state === "WAITING_CODE" || (all && a.state === "WAITING_DEVICE"))) return;
  const ended = await agentLoginCancel(a.attemptId).catch(() => null);
  if (ended && open) set(ended);
}
/** W77 (L-b): the attempt still starting or waiting for a code (the settings dialog cancels it when closed after a tab switch). */
function pendingId(): string | null {
  const a = attempt.value;
  return a && (a.state === "STARTING" || a.state === "WAITING_CODE") ? a.attemptId : null;
}
defineExpose({ cancelPending, pendingId });
async function openUrl() {
  const url = attempt.value?.loginUrl;
  if (!url) return;
  try {
    await openExternalUrl(url);
  } catch {
    error.value = "ブラウザで開けない（URL をコピーして開く）";
  }
}
async function copy(what: "url" | "code") {
  const v = what === "url" ? attempt.value?.loginUrl : attempt.value?.deviceCode;
  if (!v) return;
  try {
    await navigator.clipboard.writeText(v);
    copied.value = what;
    setTimeout(() => (copied.value = null), 1500);
  } catch {
    error.value = "コピーできない";
  }
}
function onVisibility() {
  if (!document.hidden) {
    if (timer) clearTimeout(timer);
    timer = null;
    void poll();
  }
}

onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 1000);
  document.addEventListener("visibilitychange", onVisibility);
  if (props.attemptId) void resume(props.attemptId);
  else if (props.autoStart) void start();
});
/** W77 (M-A): the panel made again: read the attempt this parent started; a finished one shows how it ended (no new start). */
async function resume(id: string) {
  busy.value = true;
  try {
    const a = await agentLoginAttemptGet(id);
    if (!open) return;
    if (!a) lost.value = true;
    else attempt.value = a; // not set(): its end was already told to the parent
  } catch (e) {
    if (open) error.value = messageOf(e);
  } finally {
    busy.value = false;
  }
  schedule();
}
onBeforeUnmount(() => {
  open = false;
  // W74 (M1): no cancel here. The panel also goes away without the user asking (the list read again, a tab, the width,
  // the session gone for a moment); the center hands the running attempt to the next start, so a new panel goes on with the same URL.
  if (timer) clearTimeout(timer);
  if (clock) clearInterval(clock);
  document.removeEventListener("visibilitychange", onVisibility);
  attempt.value = null; // drop the URL and code
  code.value = "";
});

const state = computed(() => attempt.value?.state ?? null);
const finished = computed(() => !!state.value && loginFinished(state.value));
</script>

<template>
  <div class="flex w-full min-w-0 flex-col gap-2" :class="embedded ? '' : 'border-cork-border rounded border p-2'" data-testid="agent-login" :data-state="state ?? ''">
    <div v-if="!embedded || (attempt && !finished)" class="flex items-center gap-2">
      <span v-if="!embedded" class="min-w-0 truncate text-sm font-medium">「{{ agentName }}」のログイン</span>
      <span v-if="attempt && !finished" class="text-cork-muted ml-auto text-xs" data-testid="agent-login-remaining">残り {{ remainingText(attempt.expiresAt, now) }}</span>
    </div>
    <p v-if="!attempt && busy" class="text-cork-muted text-xs">ログインを始めている…</p>
    <p v-if="lost && !attempt && !busy" class="text-cork-danger-text text-xs" data-testid="agent-login-lost">ログインの状態が分からなくなった。やり直す</p>
    <p v-if="attempt && !finished && pollFailures >= 3" class="text-cork-danger-text text-xs" data-testid="agent-login-unreachable">center に繋がらない（再試行している）</p>
    <p v-if="attempt" class="text-xs break-words whitespace-pre-wrap" :class="finished && state !== 'SUCCEEDED' ? 'text-cork-danger-text' : 'text-cork-muted'" data-testid="agent-login-state">
      {{ loginStateText(attempt) }}
    </p>

    <template v-if="state === 'WAITING_CODE' && attempt?.loginUrl">
      <p class="text-xs">1. 下の URL をブラウザで開いてログインする</p>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <a :href="attempt.loginUrl" target="_blank" rel="noopener noreferrer" class="text-primary min-w-0 flex-1 font-mono text-xs break-all" data-testid="agent-login-url" @click.prevent="openUrl">{{ attempt.loginUrl }}</a>
        <UButton size="xs" variant="soft" :label="copied === 'url' ? '写した' : '写す'" data-testid="agent-login-copy-url" @click="copy('url')" />
      </div>
      <p class="text-xs">2. 表示されたコードを貼る</p>
      <form class="flex min-w-0 gap-2" @submit.prevent="submit">
        <UInput v-model="code" class="min-w-0 flex-1 font-mono" placeholder="コード" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-testid="agent-login-code" />
        <UButton type="submit" size="sm" label="送信" :loading="busy" :disabled="busy || !code.trim()" data-testid="agent-login-submit" />
      </form>
    </template>

    <form v-if="state === 'WAITING_CODE' && !attempt?.loginUrl" class="flex min-w-0 gap-2" @submit.prevent="submit">
      <UInput v-model="code" class="min-w-0 flex-1 font-mono" placeholder="コード" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-testid="agent-login-code" />
      <UButton type="submit" size="sm" label="送信" :loading="busy" :disabled="busy || !code.trim()" data-testid="agent-login-submit" />
    </form>

    <template v-if="state === 'WAITING_DEVICE'">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <a v-if="attempt?.loginUrl" :href="attempt.loginUrl" target="_blank" rel="noopener noreferrer" class="text-primary min-w-0 flex-1 font-mono text-xs break-all" data-testid="agent-login-url" @click.prevent="openUrl">{{ attempt.loginUrl }}</a>
        <UButton v-if="attempt?.loginUrl" size="xs" variant="soft" :label="copied === 'url' ? '写した' : '写す'" data-testid="agent-login-copy-url" @click="copy('url')" />
      </div>
      <div class="flex items-center gap-2">
        <span class="font-mono text-2xl font-semibold tracking-widest break-all" data-testid="agent-login-device-code">{{ attempt?.deviceCode }}</span>
        <UButton size="xs" variant="soft" :label="copied === 'code' ? '写した' : '写す'" data-testid="agent-login-copy-code" @click="copy('code')" />
      </div>
    </template>

    <p v-if="error" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="agent-login-error">{{ error }}</p>
    <div class="flex flex-wrap justify-end gap-2">
      <UButton v-if="!finished && attempt" size="sm" variant="ghost" color="neutral" label="やめる" :disabled="busy" data-testid="agent-login-cancel" @click="cancel" />
      <span v-if="showRetry && retryWait > 0" class="text-cork-muted self-center text-xs" data-testid="agent-login-retry-wait">あと {{ retryWait }} 秒</span>
      <UButton v-if="showRetry" size="sm" label="やり直す" :loading="busy" :disabled="retryWait > 0" data-testid="agent-login-retry" @click="start" />
      <UButton v-if="closable && ((finished && !(embedded && state === 'SUCCEEDED')) || (!attempt && error) || (lost && !attempt))" size="sm" variant="ghost" color="neutral" label="閉じる" data-testid="agent-login-close" @click="emit('close')" />
    </div>
  </div>
</template>
