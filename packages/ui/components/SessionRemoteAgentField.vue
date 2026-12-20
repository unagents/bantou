<script setup lang="ts">
// #43: the agent + model a session runs on a remote server. Apart from the local agent / model above: its own heading and note.
// Pick a server (only those the session may use) -> pick from that server's own list (no free input) -> save. Not shown on an older center.
import { getSessionSettings } from "../api";
import { fetchRemoteAgentServers, fetchSessionRemoteAgents, removeRemoteAgent, REMOTE_BLOCKED_NOTE, remoteStateText, setRemoteAgent, type RemoteAgentSelection, type RemoteAgentServer } from "../api/remote-agents";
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
const brokerError = ref<string | null>(null);
const serverId = ref<string | null>(null);
const agentId = ref<string | null>(null);
const modelId = ref<string | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<string | null>(null);

async function load() {
  try {
    const [s, sel, st] = await Promise.all([fetchRemoteAgentServers(), fetchSessionRemoteAgents(props.name), getSessionSettings(props.name).catch(() => null)]);
    if (!s || !sel) {
      servers.value = "old";
      return;
    }
    servers.value = s.servers;
    brokerError.value = s.brokerError;
    saved.value = sel;
    range.value = st?.servers ?? null;
    loadError.value = null;
  } catch (e) {
    servers.value = [];
    loadError.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);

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
      const [s, sel] = await Promise.all([fetchRemoteAgentServers(), fetchSessionRemoteAgents(props.name)]);
      if (!alive) return;
      if (s) {
        servers.value = s.servers;
        brokerError.value = s.brokerError;
      }
      if (sel) saved.value = sel;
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
watch(() => props.row, async () => {
  if (servers.value === "old" || busy.value) return;
  try {
    const sel = await fetchSessionRemoteAgents(props.name);
    if (sel) saved.value = sel;
  } catch {
    // keep what is shown
  }
});

/** The reason of the center starts with a mark like `[unreachable]`: the screen shows the sentence only. */
const plainReason = (m: string) => m.replace(/^(\s*\[[^\]]*\])+\s*/, "");
const visible = computed(() => servers.value !== "old");
const choices = computed(() => (Array.isArray(servers.value) ? servers.value : []).filter((s) => range.value === null || range.value.includes(s.name)));
const server = computed(() => choices.value.find((s) => s.name === serverId.value) ?? null);
const agents = computed<PickerAgent[]>(() =>
  (server.value?.agents ?? []).map((a) => ({
    id: a.pluginId,
    label: a.pluginId,
    models: a.models.map((m) => ({ id: m.modelId, label: m.label })),
    defaultModelId: a.defaultModelId,
  })),
);
const serverNote = computed(() => {
  const s = server.value;
  if (!s) return null;
  if (s.state !== "known" && s.message) return plainReason(s.message);
  if (s.state === "checking") return "確かめています";
  if (s.state === "unsupported") return "この server は古く、エージェントを選べない（server の更新が要る）";
  if (s.state === "unknown") return "この server の一覧を今は取れない（応答なし）";
  return s.agents && !s.agents.length ? "この server に選べるエージェントが無い" : null;
});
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
  busy.value = true;
  error.value = null;
  done.value = null;
  try {
    const r = await setRemoteAgent(props.name, serverId.value!, agentId.value!, modelId.value!);
    saved.value = Array.isArray(r) ? r : saved.value;
    done.value = `${serverId.value} の選択を保存した`;
    emit("updated");
  } catch (e) {
    error.value = `保存していません: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}
async function remove(sv: string) {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  done.value = null;
  try {
    const rest = await removeRemoteAgent(props.name, sv);
    saved.value = Array.isArray(rest) ? rest : saved.value.filter((x) => x.server !== sv);
    done.value = sv === "" ? "名前が読めない設定を消した" : `${sv} の選択を消した`;
    emit("updated");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="visible" class="border-cork-border flex flex-col gap-2 rounded border p-2" data-testid="settings-remote-agent">
    <UFormField label="リモート実行のエージェント・モデル" help="別の server へ仕事を渡す時に、その server で動かすエージェントとモデル。上の、この session 自身のエージェント・モデルとは別（server ごとに保存する）。">
      <div class="flex flex-col gap-3">
        <p v-if="servers === null" class="text-cork-muted text-xs" role="status">読み込み中…</p>
        <p v-if="loadError" class="text-cork-danger-text text-xs" data-testid="settings-remote-agent-load-error">server の一覧を取れない: {{ loadError }}</p>
        <p v-if="stalled" class="text-cork-warning-text flex flex-wrap items-center gap-2 text-xs" data-testid="settings-remote-agent-stalled">
          確かめの答えが来ない。
          <UButton size="xs" color="neutral" variant="subtle" label="確かめ直す" data-testid="settings-remote-agent-recheck" @click="recheck" />
        </p>
        <p v-if="brokerError" class="text-cork-warning-text text-xs" data-testid="settings-remote-agent-broker-error">{{ brokerError }}</p>
        <ul v-if="saved.length" class="flex flex-col gap-1" data-testid="settings-remote-agent-list">
          <li v-for="(s, i) in saved" :key="`${i}:${s.server}`" class="flex flex-wrap items-center gap-2 text-sm" :data-testid="`settings-remote-agent-row-${s.server}`">
            <span v-if="s.server === ''" class="min-w-0 flex-1" :data-testid="`settings-remote-agent-nameless`">
              <span class="font-medium">Server の名前が読めない設定</span>
              <span class="text-cork-warning-text block text-xs break-words" data-testid="settings-remote-agent-state-">{{ remoteStateText("unreadable") }}</span>
            </span>
            <span v-else class="min-w-0 flex-1">
              <span class="font-medium">{{ s.server }}</span>: {{ s.pluginId }} / {{ s.modelId }}
              <span :class="s.state === 'usable' ? 'text-cork-muted' : 'text-cork-warning-text'" class="text-xs break-words" :data-testid="`settings-remote-agent-state-${s.server}`">
                （{{ remoteStateText(s.state) }}{{ s.state !== "usable" && s.message ? `: ${plainReason(s.message)}` : "" }}）
              </span>
              <span v-if="s.state !== 'usable' && s.state !== 'checking'" class="text-cork-warning-text block text-xs" :data-testid="`settings-remote-agent-blocked-${s.server}`">{{ REMOTE_BLOCKED_NOTE }}</span>
            </span>
            <UButton size="xs" color="neutral" variant="subtle" label="消す" :disabled="disabled || busy" :aria-label="s.server === '' ? '名前が読めない設定を消す' : `${s.server} の選択を消す`" :data-testid="`settings-remote-agent-remove-${s.server}`" @click="remove(s.server)" />
          </li>
        </ul>
        <p v-else-if="servers !== null" class="text-cork-muted text-xs" data-testid="settings-remote-agent-none">未設定: 今までどおり（Claude）で動く</p>
        <div class="flex flex-col gap-1">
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
          <p v-if="!choices.length && servers !== null" class="text-cork-muted text-xs" data-testid="settings-remote-agent-no-servers">使える server が無い（上の「使う server」で選べる）</p>
          <p v-if="serverNote" class="text-cork-warning-text text-xs" data-testid="settings-remote-agent-server-note">{{ serverNote }}</p>
        </div>
        <AgentModelPicker
          v-if="server && server.state === 'known'"
          :key="serverId ?? ''"
          v-model:agent-id="agentId"
          v-model:model-id="modelId"
          :agents="agents"
          required
          :disabled="disabled || busy"
          empty-text="この server に選べるエージェントが無い"
          testid="settings-remote-agent-picker"
        />
        <p v-else class="text-cork-muted text-xs" data-testid="settings-remote-agent-pick-first">先に対象の server を選ぶと、その server のエージェントとモデルを選べる</p>
        <div class="flex flex-wrap items-center gap-2">
          <UButton label="リモート実行の選択を保存" size="sm" :loading="busy" :disabled="disabled || busy || !canSave || unchanged" data-testid="settings-remote-agent-save" @click="save" />
          <span v-if="agentId && !modelId" class="text-cork-muted text-xs" data-testid="settings-remote-agent-need-model">この server に既定のモデルが無い。モデルを選ぶと保存できる</span>
        </div>
        <p v-if="done" class="text-cork-muted text-xs" data-testid="settings-remote-agent-done">{{ done }}</p>
        <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="settings-remote-agent-error">{{ error }}</p>
      </div>
    </UFormField>
  </div>
</template>
