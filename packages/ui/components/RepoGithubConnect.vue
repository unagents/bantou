<script setup lang="ts">
// Connecting GitHub (docs/design/project-repository.md 4・15.1・D2〜D4): the device flow of the center's GitHub App, then the orgs.
// The user opens the URL in their own browser and types the code; the center asks GitHub in the background and this panel reads the
// flow's state while it waits. Once authorized, the orgs the app is installed on are listed (one connection per org).
// With `connection` (an org is added to a GitHub connection that is fine), the same user's orgs are read without a new code; the
// center says when that user must authorize again, and the flow starts then.
// The code is a short-lived secret: it is shown, never logged and never kept.
import { openExternalUrl } from "../api";
import { githubConnectCancel, githubConnectComplete, githubConnectStart, githubConnectStatus, githubInstallationList, githubInstallationsAdd } from "../api/repo";
import { GITHUB_FLOW_DONE, githubFlowText, githubPollMs, needsReauth, repoCodeOf, repoErrorText, type GithubConnectFlow, type GithubInstallation, type RepoConnection } from "../api/repo-util";
import { remainingText } from "../composables/agentLogin";
import { repoConnectionsChanged } from "../composables/repoConnections";

const props = defineProps<{ connection?: RepoConnection | null }>();
const emit = defineEmits<{ done: [rows: RepoConnection[]]; cancel: [] }>();

const flow = ref<GithubConnectFlow | null>(null);
/** The orgs read without a flow (`connection` given). */
const installs = ref<{ login: string; installUrl: string | null; installations: GithubInstallation[] } | null>(null);
const picked = ref<string[]>([]);
const busy = ref(false);
const reloading = ref(false);
const error = ref<string | null>(null);
const note = ref<string | null>(null);
/** The center no longer has the flow (it expired, or the center restarted). */
const lost = ref(false);
const pollFailures = ref(0);
const copied = ref<"url" | "code" | "install" | null>(null);
const now = ref(Date.now());
let timer: ReturnType<typeof setTimeout> | null = null;
let clock: ReturnType<typeof setInterval> | null = null;
let open = true;
/** The flow ended in connections: nothing is left to cancel. */
let completed = false;

const state = computed(() => flow.value?.state ?? null);
const candidates = computed<GithubInstallation[] | null>(() => (flow.value ? (flow.value.state === "authorized" ? (flow.value.installations ?? []) : null) : (installs.value?.installations ?? null)));
const login = computed(() => flow.value?.login ?? installs.value?.login ?? null);
/** Where the GitHub App is put on an org: the flow's, or (an org is added without a flow) the one read with the orgs. */
const installUrl = computed(() => flow.value?.installUrl ?? installs.value?.installUrl ?? null);
const failed = computed(() => lost.value || (!!state.value && GITHUB_FLOW_DONE.includes(state.value)));

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!open || flow.value?.state !== "waiting" || lost.value) return;
  timer = setTimeout(poll, githubPollMs(typeof document !== "undefined" && document.hidden));
}
function set(f: GithubConnectFlow) {
  const was = flow.value?.state;
  flow.value = f;
  // an authorization brings the same user's existing connections back to ok: the lists read again
  if (f.state === "authorized" && was !== "authorized") repoConnectionsChanged();
  // an org that is no longer a candidate is not sent
  const ids = new Set((f.installations ?? []).filter((i) => i.acceptable).map((i) => i.installationId));
  picked.value = picked.value.filter((id) => ids.has(id));
}
async function read(): Promise<boolean> {
  const id = flow.value?.flowId;
  if (!id) return false;
  try {
    const f = await githubConnectStatus(id);
    if (!open || flow.value?.flowId !== id) return false;
    pollFailures.value = 0;
    set(f);
    return true;
  } catch (e) {
    if (!open || flow.value?.flowId !== id) return false;
    if (repoCodeOf(e) === "not_found") lost.value = true;
    else pollFailures.value++;
    return false;
  }
}
async function poll() {
  timer = null;
  await read();
  schedule();
}
function dropFlow() {
  const f = flow.value;
  flow.value = null;
  if (f && !completed) void githubConnectCancel(f.flowId).catch(() => null);
}
async function start() {
  if (busy.value) return;
  dropFlow();
  completed = false;
  installs.value = null;
  picked.value = [];
  lost.value = false;
  error.value = null;
  pollFailures.value = 0;
  busy.value = true;
  try {
    const f = await githubConnectStart();
    if (!open) return void githubConnectCancel(f.flowId).catch(() => null);
    set(f);
  } catch (e) {
    // a center whose GitHub App is not set says so: its sentence is shown as it is
    if (open) error.value = repoErrorText(e);
  } finally {
    busy.value = false;
  }
  schedule();
}
/** The orgs of the connection's user, without a new code. The center asks for a new authorization when it is needed. */
async function readInstalls() {
  const c = props.connection;
  if (!c) return;
  busy.value = true;
  error.value = null;
  let again = false;
  try {
    const r = await githubInstallationList(c.id);
    if (!open) return;
    installs.value = r;
    const ids = new Set(r.installations.filter((i) => i.acceptable).map((i) => i.installationId));
    picked.value = picked.value.filter((id) => ids.has(id));
  } catch (e) {
    if (!open) return;
    if (repoCodeOf(e) === "needs_reauth") again = true;
    else error.value = repoErrorText(e);
  } finally {
    busy.value = false;
  }
  if (again) await reauthorize();
}
/** The center says the user must authorize again: the flow starts (with a new code). */
async function reauthorize() {
  note.value = "接続し直しが要るので、GitHub での承認からやり直す";
  await start();
}
/** Read the candidates once more (the user installed the app on an org in the browser and came back). */
async function reload() {
  if (reloading.value) return;
  reloading.value = true;
  error.value = null;
  try {
    if (flow.value) {
      if (!(await read()) && !lost.value) error.value = "読み直せなかった";
    } else await readInstalls();
  } finally {
    reloading.value = false;
  }
}
async function complete() {
  if (busy.value || !picked.value.length) return;
  busy.value = true;
  error.value = null;
  let again = false;
  try {
    const ids = [...picked.value];
    let rows: RepoConnection[];
    if (flow.value) {
      rows = await githubConnectComplete(flow.value.flowId, ids);
      completed = true;
    } else if (props.connection) rows = await githubInstallationsAdd(props.connection.id, ids);
    else return;
    repoConnectionsChanged();
    if (open) emit("done", rows);
  } catch (e) {
    if (!open) return;
    if (!flow.value && repoCodeOf(e) === "needs_reauth") again = true;
    else {
      error.value = repoErrorText(e);
      // the center may have lost the flow (restarted): the state is read once, and 「やり直す」 comes when it is gone
      if (flow.value) void read();
    }
  } finally {
    busy.value = false;
  }
  if (again) await reauthorize();
}

async function openUrl(url: string | null | undefined) {
  if (!url) return;
  try {
    await openExternalUrl(url);
  } catch {
    error.value = "ブラウザで開けない（URL をコピーして開く）";
  }
}
async function copy(what: "url" | "code" | "install") {
  const v = what === "url" ? flow.value?.verificationUri : what === "code" ? flow.value?.userCode : installUrl.value;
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
  if (document.hidden || flow.value?.state !== "waiting") return;
  if (timer) clearTimeout(timer);
  void poll();
}

onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 1000);
  document.addEventListener("visibilitychange", onVisibility);
  if (props.connection && !needsReauth(props.connection)) void readInstalls();
  else void start();
});
onBeforeUnmount(() => {
  open = false;
  if (timer) clearTimeout(timer);
  if (clock) clearInterval(clock);
  document.removeEventListener("visibilitychange", onVisibility);
  // closed before the orgs were chosen: the center drops the flow (the code is of no use any more)
  dropFlow();
});
</script>

<template>
  <div class="flex w-full min-w-0 flex-col gap-3" data-testid="repo-github" :data-state="lost ? 'lost' : (state ?? (installs ? 'installations' : ''))">
    <p v-if="note" class="text-cork-muted text-xs" data-testid="repo-github-note">{{ note }}</p>
    <p v-if="busy && !flow && !installs" class="text-cork-muted text-xs">{{ connection && !note ? "org を読んでいる…" : "GitHub の接続を始めている…" }}</p>

    <template v-if="flow && !lost">
      <div class="flex items-center gap-2">
        <p class="min-w-0 text-xs break-words" :class="failed ? 'text-cork-danger-text' : 'text-cork-muted'" data-testid="repo-github-state">{{ githubFlowText(flow) }}</p>
        <span v-if="state === 'waiting'" class="text-cork-muted ml-auto shrink-0 text-xs" data-testid="repo-github-remaining">残り {{ remainingText(flow.expiresAt, now) }}</span>
      </div>
      <p v-if="state === 'waiting' && pollFailures >= 3" class="text-cork-danger-text text-xs" data-testid="repo-github-unreachable">center に繋がらない（再試行している）</p>
    </template>
    <p v-if="lost" class="text-cork-danger-text text-xs" data-testid="repo-github-lost">接続の流れが無くなった（期限切れ、または center の再起動）。やり直す</p>

    <template v-if="flow && state === 'waiting' && !lost">
      <p class="text-xs">1. 下の URL を自分のブラウザで開く</p>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <a :href="flow.verificationUri ?? undefined" target="_blank" rel="noopener noreferrer" class="text-primary min-w-0 flex-1 font-mono text-xs break-all" data-testid="repo-github-url" @click.prevent="openUrl(flow.verificationUri)">{{ flow.verificationUri }}</a>
        <UButton size="xs" variant="soft" :label="copied === 'url' ? '写した' : '写す'" data-testid="repo-github-copy-url" @click="copy('url')" />
      </div>
      <p class="text-xs">2. 開いた画面にこのコードを入れて承認する</p>
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono text-2xl font-semibold tracking-widest break-all" data-testid="repo-github-code">{{ flow.userCode }}</span>
        <UButton size="xs" variant="soft" :label="copied === 'code' ? '写した' : '写す'" data-testid="repo-github-copy-code" @click="copy('code')" />
      </div>
      <p class="text-xs">3. 使う org に GitHub App を入れる（org の owner が行う。「All repositories」を選ぶ。済んでいれば要らない）</p>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <a :href="flow.installUrl" target="_blank" rel="noopener noreferrer" class="text-primary min-w-0 flex-1 font-mono text-xs break-all" data-testid="repo-github-install-url" @click.prevent="openUrl(flow.installUrl)">{{ flow.installUrl }}</a>
        <UButton size="xs" variant="soft" :label="copied === 'install' ? '写した' : '写す'" data-testid="repo-github-copy-install" @click="copy('install')" />
      </div>
    </template>

    <p v-if="connection && state === 'authorized' && !lost" class="text-xs" data-testid="repo-github-restored">承認し直したので、この利用者の接続は元に戻った。このまま閉じてよい（org を足す時だけ、下から選ぶ）</p>
    <template v-if="candidates && !lost">
      <p v-if="!flow && login" class="text-cork-muted text-xs" data-testid="repo-github-login">GitHub の利用者 {{ login }} で見える org</p>
      <template v-if="installUrl">
        <p class="text-xs">{{ flow ? "使う" : "足したい" }} org に GitHub App が入っていなければ、下の URL で入れてから「再読み込み」を押す（「All repositories」を選ぶ）</p>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <a :href="installUrl" target="_blank" rel="noopener noreferrer" class="text-primary min-w-0 flex-1 font-mono text-xs break-all" data-testid="repo-github-install-url" @click.prevent="openUrl(installUrl)">{{ installUrl }}</a>
          <UButton size="xs" variant="soft" :label="copied === 'install' ? '写した' : '写す'" data-testid="repo-github-copy-install" @click="copy('install')" />
        </div>
      </template>
      <p v-else class="text-xs">足したい org に GitHub App を入れてから「再読み込み」を押す（「All repositories」を選ぶ）</p>
      <div class="flex items-center gap-2">
        <span class="text-sm font-medium">接続する org</span>
        <UButton class="ml-auto" size="xs" variant="soft" color="neutral" icon="i-lucide-refresh-cw" label="再読み込み" :loading="reloading" :disabled="busy" data-testid="repo-github-reload" @click="reload" />
      </div>
      <p v-if="!candidates.length" class="text-cork-muted text-xs" data-testid="repo-github-empty">GitHub App の入っている org が無い</p>
      <ul v-else class="flex flex-col gap-1" data-testid="repo-github-installations">
        <li v-for="i in candidates" :key="i.installationId" class="border-cork-border flex min-w-0 flex-col rounded border p-2" :data-testid="`repo-github-installation-${i.login}`" :data-acceptable="i.acceptable">
          <UCheckbox
            :model-value="picked.includes(i.installationId)"
            :label="i.login"
            :description="i.acceptable ? (i.connection ? '接続済み（選ぶと更新する）' : undefined) : `選べない: ${i.reason ?? '接続として受けられない'}`"
            :disabled="!i.acceptable || busy"
            :ui="{ root: 'pointer-coarse:min-h-11 pointer-coarse:items-center', description: 'break-words' }"
            @update:model-value="(v: boolean | 'indeterminate') => (picked = v === true ? [...picked, i.installationId] : picked.filter((x) => x !== i.installationId))"
          />
        </li>
      </ul>
    </template>

    <p v-if="error" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="repo-github-error">{{ error }}</p>
    <div class="flex flex-wrap justify-end gap-2">
      <UButton variant="ghost" color="neutral" :label="state === 'authorized' && !lost ? '閉じる' : 'やめる'" :disabled="busy" data-testid="repo-github-cancel" @click="emit('cancel')" />
      <UButton v-if="failed || (!flow && !installs && error)" label="やり直す" :loading="busy" data-testid="repo-github-retry" @click="connection && !needsReauth(connection) && !note ? readInstalls() : start()" />
      <UButton v-if="candidates && !lost" label="接続する" :loading="busy" :disabled="busy || !picked.length" data-testid="repo-github-complete" @click="complete" />
    </div>
  </div>
</template>
