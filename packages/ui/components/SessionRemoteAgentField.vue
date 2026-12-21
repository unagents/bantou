<script setup lang="ts">
// #43: the agent + model a session runs on a remote server. Apart from the local agent / model above: its own heading and note.
// Pick a server (only those the session may use) -> pick from that server's own list (no free input) -> save. Not shown on an older center.
import { getSessionSettings } from "../api";
import { fetchAgentPluginSync } from "../api/agent-plugins";
import { fetchRemoteAgentServers, fetchSessionRemoteAgents, removeRemoteAgent, setRemoteAgent, type RemoteAgentSelection, type RemoteAgentServer } from "../api/remote-agents";
import { blockedText, BROKER_DOWN_TEXT, choiceNames, launchReadinessLine, loadErrorText, noServersText, removeErrorText, rowLine, saveErrorText, serverLine, stalledText, type ServerPluginSync, type Tone } from "../api/remote-agent-text";
import { fetchKindModels, type KindModels } from "../api/center";
import { agentKindLabel } from "../composables/namedAgents";
import type { PickerAgent } from "./AgentModelPicker.vue";
import type { Session } from "../types";

const props = defineProps<{ name: string; row?: Session; disabled?: boolean }>();
const emit = defineEmits<{ updated: [] }>();

/** null = not loaded; "old" = this center has no remote agents (the section is hidden). */
const servers = ref<RemoteAgentServer[] | null | "old">(null);
const saved = ref<RemoteAgentSelection[]>([]);
/** The session's own server range (null = all). */
const range = ref<string[] | null>(null);
const loadError = ref<string | null>(null);
/** The center could not ask for the servers (agent-messenger does not answer): what is shown of them is not known now. */
const brokerDown = ref(false);
const serverId = ref<string | null>(null);
const agentId = ref<string | null>(null);
const modelId = ref<string | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<string | null>(null);

// An answer that was asked for before a save (or before a later read) is older than what is shown: dropped, else the old choice comes back on the screen.
let reads = 0;
/** The saved choices changed while a save was on its way (or the save got no answer): read them after it. */
let readAfter = false;
async function readSaved() {
  const n = ++reads;
  const sel = await fetchSessionRemoteAgents(props.name);
  if (sel && alive && n === reads) saved.value = sel;
}

async function load() {
  servers.value = null;
  loadError.value = null;
  try {
    const [s, sel, st] = await Promise.all([fetchRemoteAgentServers(), fetchSessionRemoteAgents(props.name), getSessionSettings(props.name).catch(() => null)]);
    if (!s || !sel) {
      servers.value = "old";
      return;
    }
    servers.value = s.servers;
    brokerDown.value = !!s.brokerError;
    saved.value = sel;
    range.value = st?.servers ?? null;
  } catch (e) {
    servers.value = [];
    loadError.value = loadErrorText(e);
  }
}
onMounted(load);
/** The Center's per-Server plugin preparation (information only: it never stops a launch). null = not told. */
const sync = ref<ServerPluginSync[] | null>(null);
onMounted(() => void fetchAgentPluginSync().then((l) => (sync.value = l)).catch(() => {}));
/** The center's own model names: for the saved choice of a server whose list is not there now. Without them the rows show the ids. */
const ownModels = ref<KindModels[]>([]);
onMounted(() => void fetchKindModels().then((l) => (ownModels.value = l ?? [])).catch(() => {}));

// A Server list has no change event: while something is `checking` (a Server or a selection), ask again every 2 s, up to POLL_MAX times; stop when none is left or the screen goes away.
const POLL_MS = 2000;
const POLL_MAX = 15;
let timer: ReturnType<typeof setTimeout> | null = null;
let polls = 0;
let alive = true;
/** Polling gave up while something is still `checking`: the screen says so and offers to ask again. */
const stalled = ref(false);
const checking = () => (Array.isArray(servers.value) && servers.value.some((s) => s.state === "checking")) || saved.value.some((x) => x.state === "checking");
function stopPoll() {
  if (timer) clearTimeout(timer);
  timer = null;
}
async function pollOnce() {
  timer = null;
  if (!alive || servers.value === "old") return;
  polls++;
  if (!busy.value) {
    try {
      const [s] = await Promise.all([fetchRemoteAgentServers(), readSaved()]);
      if (!alive) return;
      if (s) {
        servers.value = s.servers;
        brokerDown.value = !!s.brokerError;
      }
    } catch {
      // keep what is shown; the next round tries again
    }
  }
  schedulePoll();
}
function schedulePoll() {
  if (!alive || timer || !checking()) return;
  if (polls >= POLL_MAX) {
    stalled.value = true;
    return;
  }
  timer = setTimeout(pollOnce, POLL_MS);
}
watch([servers, saved], () => {
  if (!checking()) {
    stopPoll();
    polls = 0;
    stalled.value = false;
  } else schedulePoll();
});
function recheck() {
  stalled.value = false;
  polls = 0;
  stopPoll();
  void pollOnce();
}
onBeforeUnmount(() => {
  alive = false;
  stopPoll();
});
// the center tells a change by sessionsChanged (the row is replaced): read the saved selections again
watch(() => props.row, () => {
  if (servers.value === "old") return;
  if (busy.value) readAfter = true;
  else void readSaved().catch(() => {}); // a failed read keeps what is shown
});
/** Around a save / removal: the reads already on their way are older than its answer. */
function begin() {
  busy.value = true;
  error.value = null;
  done.value = null;
  reads++;
}
function end() {
  busy.value = false;
  if (!readAfter) return;
  readAfter = false;
  void readSaved().catch(() => {});
}

const toneClass = (t: Tone) => (t === "muted" ? "text-cork-muted" : "text-cork-warning-text");
const visible = computed(() => servers.value !== "old");
const known = computed(() => (Array.isArray(servers.value) ? servers.value : []));
/** What was read is shown; while reading and after a failed read nothing is said about the choices ("unset" would be a guess). */
const loaded = computed(() => Array.isArray(servers.value) && !loadError.value);
const choices = computed(() => known.value.filter((s) => range.value === null || range.value.includes(s.name)));
const server = computed(() => choices.value.find((s) => s.name === serverId.value) ?? null);
const agents = computed<PickerAgent[]>(() =>
  (server.value?.agents ?? []).map((a) => ({
    id: a.pluginId,
    label: agentKindLabel(a.pluginId),
    models: a.models.map((m) => ({ id: m.modelId, label: m.label })),
    defaultModelId: a.defaultModelId,
  })),
);
const rowContext = computed(() => ({ stalled: stalled.value, brokerDown: brokerDown.value, nameless: saved.value.some((x) => x.server === "") }));
const rows = computed(() => saved.value.map((s) => ({ ...s, names: s.pluginId ? choiceNames(s, known.value, ownModels.value) : null, line: rowLine(s, rowContext.value) })));
const blocked = computed(() => blockedText(saved.value, brokerDown.value));
const serverNote = computed(() => (server.value ? serverLine(server.value, { ...rowContext.value, rowSays: saved.value.some((x) => x.server === serverId.value && x.state === "checking") }) : null));
const waitingFor = computed(() => [...saved.value.filter((x) => x.state === "checking").map((x) => x.server), ...choices.value.filter((s) => s.state === "checking").map((s) => s.name)]);
const readiness = computed(() => (server.value?.state === "known" ? launchReadinessLine({ launchV2: server.value.launchV2, sync: sync.value, server: server.value.name, pluginId: agentId.value }) : null));
const canSave = computed(() => !!server.value && server.value.state === "known" && !!agentId.value && !!modelId.value);
const unchanged = computed(() => saved.value.some((x) => x.server === serverId.value && x.pluginId === agentId.value && x.modelId === modelId.value && x.state === "usable"));
// another server: pick again (the saved choice of the other server stays as it is)
function onServer(e: Event) {
  serverId.value = (e.target as HTMLSelectElement).value || null;
  agentId.value = null;
  modelId.value = null;
  done.value = null;
  error.value = null;
}
async function save() {
  if (!canSave.value || busy.value) return;
  begin();
  try {
    const r = await setRemoteAgent(props.name, serverId.value!, agentId.value!, modelId.value!);
    saved.value = Array.isArray(r) ? r : saved.value;
    done.value = `${serverId.value} の選択を保存した`;
    emit("updated");
  } catch (e) {
    error.value = saveErrorText(e);
    readAfter = true; // refused or no answer: the list shows what the center has
  } finally {
    end();
  }
}
async function remove(sv: string) {
  if (busy.value) return;
  begin();
  try {
    const rest = await removeRemoteAgent(props.name, sv);
    saved.value = Array.isArray(rest) ? rest : saved.value.filter((x) => x.server !== sv);
    done.value = sv === "" ? "server の名前が読めない設定を消した" : `${sv} の選択を消した`;
    emit("updated");
  } catch (e) {
    error.value = removeErrorText(e);
    readAfter = true;
  } finally {
    end();
  }
}
</script>

<template>
  <div v-if="visible" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-remote-agent">
    <UFormField label="リモート実行のエージェント・モデル" help="別の server へ仕事を渡す時に、その server で動かすエージェントとモデル。上の、この session 自身のエージェント・モデルとは別（server ごとに保存する）。">
      <div class="flex flex-col gap-3">
        <p v-if="servers === null" class="text-cork-muted text-xs" role="status">読み込み中…</p>
        <p v-if="loadError" class="text-cork-danger-text flex flex-wrap items-center gap-2 text-xs" data-testid="settings-remote-agent-load-error">
          {{ loadError }}
          <UButton size="xs" color="neutral" variant="subtle" label="読み直す" data-testid="settings-remote-agent-reload" @click="load" />
        </p>
        <p v-if="stalled" class="text-cork-warning-text flex flex-wrap items-center gap-2 text-xs" data-testid="settings-remote-agent-stalled">
          <span class="min-w-0 break-words">{{ stalledText(waitingFor) }}</span>
          <UButton size="xs" color="neutral" variant="subtle" label="確かめ直す" data-testid="settings-remote-agent-recheck" @click="recheck" />
        </p>
        <p v-if="loaded && brokerDown" class="text-cork-warning-text text-xs" data-testid="settings-remote-agent-broker-error">{{ BROKER_DOWN_TEXT }}</p>
        <ul v-if="loaded && rows.length" class="flex flex-col gap-1" data-testid="settings-remote-agent-list">
          <li v-for="(s, i) in rows" :key="`${i}:${s.server}`" class="flex flex-wrap items-center gap-2 text-sm" :data-testid="`settings-remote-agent-row-${s.server}`">
            <span class="min-w-0 flex-1 break-words" :data-testid="s.server === '' ? 'settings-remote-agent-nameless' : undefined">
              <span class="font-medium">{{ s.server === "" ? "server の名前が読めない設定" : s.server }}</span><template v-if="s.names">: {{ s.names.agent }} / {{ s.names.model }}</template>
              <span v-if="s.state === 'usable'" class="text-cork-muted text-xs whitespace-nowrap" :data-testid="`settings-remote-agent-state-${s.server}`">（{{ s.line.text }}）</span>
              <span v-else class="block text-xs" :class="toneClass(s.line.tone)" :data-testid="`settings-remote-agent-state-${s.server}`">{{ s.line.text }}</span>
            </span>
            <UButton size="xs" color="neutral" variant="subtle" label="消す" :disabled="disabled || busy" :aria-label="s.server === '' ? 'server の名前が読めない設定を消す' : `${s.server} の選択を消す`" :data-testid="`settings-remote-agent-remove-${s.server}`" @click="remove(s.server)" />
          </li>
        </ul>
        <p v-if="loaded && blocked" class="text-cork-muted text-xs" data-testid="settings-remote-agent-blocked">{{ blocked }}</p>
        <p v-if="loaded && !rows.length" class="text-cork-muted text-xs" data-testid="settings-remote-agent-none">未設定: 今までどおり（Claude）で動く</p>
        <div v-if="loaded" class="flex flex-col gap-1">
          <label for="settings-remote-agent-server" class="text-cork-text text-sm">対象の server</label>
          <select
            id="settings-remote-agent-server"
            :value="serverId ?? ''"
            :disabled="disabled || busy"
            class="border-cork-border bg-cork-surface text-cork-text min-h-11 w-full rounded border px-2 text-sm"
            data-testid="settings-remote-agent-server"
            @change="onServer"
          >
            <option value="" disabled>選んでください</option>
            <option v-for="s in choices" :key="s.name" :value="s.name">{{ s.name }}</option>
          </select>
          <p v-if="!choices.length && !brokerDown" class="text-cork-muted text-xs" data-testid="settings-remote-agent-no-servers">{{ noServersText(known.length, range) }}</p>
          <p v-if="serverNote" class="text-xs" :class="toneClass(serverNote.tone)" data-testid="settings-remote-agent-server-note">{{ serverNote.text }}</p>
        </div>
        <AgentModelPicker
          v-if="loaded && server?.state === 'known' && agents.length"
          :key="serverId ?? ''"
          v-model:agent-id="agentId"
          v-model:model-id="modelId"
          :agents="agents"
          required
          :disabled="disabled || busy"
          testid="settings-remote-agent-picker"
        />
        <p v-if="loaded && !server && choices.length" class="text-cork-muted text-xs" data-testid="settings-remote-agent-pick-first">先に対象の server を選ぶと、その server のエージェントとモデルを選べる</p>
        <p v-if="loaded && readiness" class="text-xs" :class="toneClass(readiness.tone)" data-testid="settings-remote-agent-readiness">{{ readiness.text }}</p>
        <div v-if="loaded" class="flex flex-wrap items-center gap-2">
          <UButton label="リモート実行の選択を保存" size="sm" :loading="busy" :disabled="disabled || busy || !canSave || unchanged" data-testid="settings-remote-agent-save" @click="save" />
          <span v-if="agentId && !modelId && agents.some((a) => a.id === agentId && a.models?.length)" class="text-cork-muted text-xs" data-testid="settings-remote-agent-need-model">この server に既定のモデルが無い。モデルを選ぶと保存できる</span>
        </div>
        <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-remote-agent-done">{{ done }}</p>
        <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-remote-agent-error">{{ error }}</p>
      </div>
    </UFormField>
  </div>
</template>
