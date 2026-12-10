<script setup lang="ts">
import { useElementSize, useIntervalFn } from "@vueuse/core";
import { brokerConnect, brokerStatus, CENTER_RUNNING_EVENT, centerConnection, centerUpdateGet, OS_NETWORK_EVENT } from "#bantou-ui/api";
import type { BrokerStatus, Task } from "#bantou-ui/types";
import { OPEN_CENTER_UPDATE_EVENT } from "#bantou-ui/api/updater";
import { getPlatform, getTransport } from "~/tauri";

const { dir, loaded, load, pickAndOpen } = useWorkspace();
const board = useBoard(dir);
const { threads, centerList, sessions, activityCounts, waitingCount, running, refresh } = board;
const {
  selectedName,
  selectedGroup,
  fromConfig,
  settingsFor,
  settingsDialogOpen,
  openSettings,
  activityFilter,
  toggleFilter,
  sideRows,
  addSessionOpen,
  settingsOpen,
  centerOpen,
  addSessionDisabledReason,
  onSessionRenamed,
  onSessionUpdated,
  onSessionCreated,
  loginOpen,
  onLoggedIn,
  sleep,
  openSession,
} = useSessionBoard(board);
const toast = useToast();
// Sleeping a session whose background work cannot be counted needs the user's go-ahead.
const sleepAsk = ref<{ name: string; message: string; proceed: () => void } | null>(null);
const sleepAskOpen = computed({ get: () => sleepAsk.value !== null, set: (v) => { if (!v) sleepAsk.value = null; } });
const askSleep = (name: string, message: string, proceed: () => void): void => {
  sleepAsk.value = { name, message, proceed };
};
const confirmSleep = (): void => {
  const a = sleepAsk.value;
  sleepAsk.value = null;
  a?.proceed();
};
const changes = useSessionChanges(() => selectedGroup.value?.name);
// The Changes panel shares the row's horizontal scroll and keeps a fixed width.
const changesWidth = 240;
const paneRow = ref<HTMLElement | null>(null);
const { width: paneRowWidth } = useElementSize(paneRow);
const pane = usePaneWidths(computed(() => Math.max(0, paneRowWidth.value - changesWidth)));
// Approvals: the header's count is kept by the subscription while the app runs; the dialog shows the ledger.
const approvalsStore = useApprovals();
const approvalOpen = ref(false);
const { state: updaterState, checkManually, installAndRestart } = useUpdater();

useWorkspaceWatcher(dir, () => void refresh());

const broker = ref<BrokerStatus | null>(null);

// How this app was launched does not change while it runs, and it is not about a workspace: asked once.
const lanBlocked = ref(false);
onMounted(async () => {
  try {
    lanBlocked.value = (await getTransport().invoke<boolean | null>("launch_lan_blocked")) === true;
  } catch {
    lanBlocked.value = false;
  }
});

// Menu "center を更新..." (emitted to the focused window only): the same as the header's "center を更新" (状態, and a check).
let offCenterUpdate: (() => void) | null = null;
let centerUpdateGone = false;
onMounted(async () => {
  const off = await getPlatform().currentWindow().listen(OPEN_CENTER_UPDATE_EVENT, () => openCenterUpdate());
  if (centerUpdateGone) off();
  else offCenterUpdate = off;
});
onBeforeUnmount(() => {
  centerUpdateGone = true;
  offCenterUpdate?.();
});

// The header's "center を更新" names the host when the center is on another host (remote / server by IP). The name is the
// one the center answers (the same as the update section shows); until it is known, the hostname of the url it is reached by.
// A center on this Mac reached by loopback is this Mac's own: no host.
const centerUpdateHost = ref<string | null>(null);
const centerUpdateUrlHost = ref<string | null>(null);
let hostRead = 0;
async function readCenterHost() {
  const seq = ++hostRead;
  try {
    const c = await centerConnection();
    const urlHost = c.source && c.source !== "sidecar" && c.url ? hostOf(c.url) : null;
    const remote = urlHost && !isLoopback(urlHost) ? urlHost : null;
    if (seq !== hostRead) return;
    // Another center than the one read last time: the name the old one answered goes; the url's hostname until the new
    // one answers. The own center (sidecar / loopback): no host.
    const changed = centerUpdateUrlHost.value !== remote;
    centerUpdateUrlHost.value = remote;
    if (!remote) return void (centerUpdateHost.value = null);
    if (changed || centerUpdateHost.value === null) centerUpdateHost.value = remote;
    if (!c.connected) return;
    try {
      const answered = (await centerUpdateGet()).host || remote;
      if (seq === hostRead) centerUpdateHost.value = answered;
    } catch {
      if (seq === hostRead) centerUpdateHost.value = remote; // an older center: the url's hostname
    }
  } catch {
    if (seq === hostRead) centerUpdateHost.value = centerUpdateUrlHost.value = null;
  }
}
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "") || null;
  } catch {
    return null;
  }
}
function isLoopback(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}
onMounted(() => void readCenterHost());
// Read again when the connection to the center changes: it comes up or goes (the reason "セッション追加" is off changes),
// the own center was started, or the network changed.
watch(addSessionDisabledReason, () => void readCenterHost());
const offHostEvents: Array<() => void> = [];
let hostEventsGone = false;
onMounted(async () => {
  for (const ev of [CENTER_RUNNING_EVENT, OS_NETWORK_EVENT]) {
    try {
      const off = await getTransport().listen(ev, () => void readCenterHost());
      if (hostEventsGone) off();
      else offHostEvents.push(off);
    } catch {
      // no event (a test transport): the other triggers still read it
    }
  }
});
onBeforeUnmount(() => {
  hostEventsGone = true;
  for (const off of offHostEvents.splice(0)) off();
});

// The header's and the menu's "center を更新" also look for a newer version once (the user asked for it): the dialog is told
// to (`checkUpdateOnOpen`). When the center dialog is already open, it goes to 状態 and checks again (`checkUpdateRequest`).
// The other way in (the server icon) only opens the dialog.
const centerCheckOnOpen = ref(false);
const centerCheckRequest = ref(0);
function openCenterUpdate() {
  if (centerOpen.value) {
    centerCheckRequest.value++;
    return;
  }
  centerCheckOnOpen.value = true;
  centerOpen.value = true;
}
function openCenter() {
  centerCheckOnOpen.value = false;
  centerOpen.value = true;
}
// The settings may point to another center: read again whenever a dialog that can change it closes.
watch([centerOpen, settingsOpen], ([c, s]) => {
  if (!c) centerCheckOnOpen.value = false;
  if (!c && !s) void readCenterHost();
});

async function enterWorkspace() {
  await refresh();
  try {
    broker.value = await brokerConnect();
  } catch (e) {
    broker.value = null;
    toast.add({ title: "broker 接続エラー", description: String(e), color: "error" });
  }
}

onMounted(async () => {
  await load();
  if (dir.value) await enterWorkspace();
});

watch(dir, async (next) => {
  if (next) await enterWorkspace();
});

// Broker status is polled lightly so the header dot reflects reconnects.
const { pause, resume } = useIntervalFn(async () => {
  if (!dir.value || !broker.value) return;
  broker.value = await brokerStatus();
}, 5000);
onMounted(resume);
onBeforeUnmount(pause);

let stopApprovals: (() => void) | undefined;
onMounted(() => (stopApprovals = approvalsStore.start()));
onBeforeUnmount(() => stopApprovals?.());

// --- thread modal ------------------------------------------------------------

const activeTask = ref<Task | null>(null);
const modalOpen = ref(false);
const activeThread = computed(() => (activeTask.value ? threads.value[activeTask.value.id] : undefined));

function openThread(t: Task) {
  activeTask.value = t;
  modalOpen.value = true;
}

watch(modalOpen, (v) => {
  if (!v) activeTask.value = null;
});
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden bg-default text-default">
    <AppHeader
      v-if="loaded"
      :workspace-path="dir"
      :waiting-count="waitingCount"
      :approval-count="approvalsStore.pending.value.length"
      :approval-attention="approvalsStore.attentionCount.value"
      :broker="broker"
      :lan-blocked="lanBlocked"
      :add-session-disabled-reason="addSessionDisabledReason"
      :updater="updaterState"
      @open="pickAndOpen"
      @add-session="addSessionOpen = true"
      :center-update-host="centerUpdateHost"
      :center-update-url-host="centerUpdateUrlHost"
      @center="openCenter"
      @center-update="openCenterUpdate"
      @approvals="approvalOpen = true"
      @settings="settingsOpen = true"
      @check-update="checkManually"
      @install-update="installAndRestart"
    />
    <div
      v-if="loaded && !dir"
      data-tauri-drag-region="deep"
      class="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 p-8"
    >
      <div class="text-center">
        <h1 class="font-display text-2xl font-semibold">bantou</h1>
        <p class="mt-1 text-sm text-muted">作業セッションとの橋渡し（Cork 形式のタスクフォルダ）</p>
      </div>
      <UButton icon="i-lucide-folder-open" label="フォルダを開く" size="lg" @click="pickAndOpen" />
    </div>

    <template v-else-if="dir">
      <div ref="paneRow" class="flex min-h-0 min-w-0 flex-1 overflow-x-auto" data-testid="pane-row">
      <div class="flex min-h-0 flex-1" :style="{ minWidth: `${pane.rowMin.value + changesWidth}px` }">
        <nav aria-label="セッション一覧" class="shrink-0 overflow-y-auto" :style="{ width: `${pane.side.value}px` }">
          <UTooltip v-if="!centerList.reachable" :text="centerList.reason ?? 'center に問い合わせられなかった'">
            <UBadge
              class="m-2"
              color="warning"
              variant="subtle"
              label="つながらない"
              data-testid="side-unreachable"
            />
          </UTooltip>
          <div
            v-if="sessions.length"
            class="border-cork-border flex flex-wrap items-center gap-1 border-b px-2 py-1.5 text-xs"
            data-testid="session-activity-summary"
            title="session ごとの作業状態（押すと絞り込み）。ヘッダーの「返答待ち」は thread の件数"
          >
            <button
              v-for="c in ACTIVITY_CHIPS.filter((x) => !x.hideZero || activityCounts[x.key] > 0)"
              :key="c.key"
              type="button"
              class="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-cork-elevated"
              :class="[
                activityFilter === c.key ? 'bg-cork-elevated ring-1 ring-current' : '',
                c.key === 'needs-input' && activityCounts[c.key] > 0 ? 'text-warning font-semibold' : c.cls ?? 'text-cork-muted',
              ]"
              :aria-pressed="activityFilter === c.key"
              :title="c.label"
              :aria-label="`${c.label} ${activityCounts[c.key]}`"
              :data-testid="`session-activity-summary-${c.key}`"
              :data-count="activityCounts[c.key]"
              @click="toggleFilter(c.key)"
            >
              <UIcon :name="c.icon" class="size-3.5" aria-hidden="true" />
              {{ activityCounts[c.key] }}
            </button>
          </div>
          <ul class="flex flex-col">
            <li v-for="g in sideRows" :key="g.name" class="border-cork-border relative flex items-stretch border-b">
              <button
                type="button"
                data-testid="side-row"
                :data-name="g.name"
                :aria-current="g.name === selectedName ? 'true' : undefined"
                class="flex min-w-0 flex-1 items-center gap-2 py-2 text-left text-sm hover:bg-cork-elevated"
                :class="[g.name === selectedName ? 'bg-cork-elevated font-semibold' : '', g.agentText || g.unusable ? 'flex-col items-stretch justify-center gap-y-1 px-2' : 'px-3']"
                @click="openSession(g.name)"
              >
                <!-- 1 段目: 折り返さない箱。名前だけが残りの幅で切れる。claude だけの行は contents（箱を作らない） -->
                <div :class="g.agentText || g.unusable ? 'flex w-full min-w-0 items-center gap-1' : 'contents'" data-testid="side-row-line">
                  <UIcon name="i-lucide-terminal-square" class="text-cork-accent size-4 shrink-0" />
                  <span class="truncate">{{ g.name }}</span>
                  <UIcon
                    v-if="g.instructions"
                    name="i-lucide-scroll-text"
                    class="text-cork-muted size-3.5 shrink-0"
                    title="追加指示つきで起動した"
                    data-testid="session-instructions-mark"
                    data-scope="side"
                  />
                  <UIcon
                    v-if="g.auth === 'login_required' || g.auth === 'keychain_locked'"
                    name="i-lucide-key-round"
                    class="size-4 shrink-0"
                    :class="g.auth === 'keychain_locked' ? 'text-cork-danger-text' : 'text-warning'"
                    :title="g.auth === 'keychain_locked' ? 'keychain ロック中' : '要再ログイン'"
                    data-testid="side-auth"
                    :data-auth="g.auth"
                  />
                  <SessionProgressMark v-if="g.progress" :progress="g.progress" :background-known="g.backgroundKnown" class="ml-auto" />
                  <SessionActivityMark v-if="g.activity" :activity="g.activity" :waiting-reply="g.remoteWaiting" :issues="g.remoteIssues" :class="g.progress ? '' : 'ml-auto'" />
                  <!-- 眠っている session はコンテキスト残量が意味を持たない: 同じ位置にスリープ表示を出す -->
                  <UBadge
                    v-if="g.sleeping"
                    color="neutral"
                    variant="subtle"
                    size="sm"
                    label="スリープ"
                    class="shrink-0 whitespace-nowrap"
                    :class="g.activity || g.progress ? '' : 'ml-auto'"
                    data-testid="side-sleeping"
                  />
                  <ContextUsage v-else :usage="g.contextUsage" percent-only :class="g.activity || g.progress ? '' : 'ml-auto'" data-scope="side" />
                </div>
                <!-- 札は 2 段目（名前を先に読ませる）。claude だけの行には出ない -->
                <span v-if="g.agentText || g.unusable" class="flex min-w-0 flex-nowrap items-center gap-x-1 overflow-hidden" data-testid="side-row-badges">
                  <AgentMark v-if="g.agentText" :text="g.agentText" :tip="g.agentTip" shrinkable />
                  <UBadge
                    v-if="g.unusable"
                    color="warning"
                    variant="subtle"
                    size="sm"
                    label="使えない"
                    class="shrink-0 whitespace-nowrap"
                    :title="g.unusable"
                    :aria-label="`使えない: ${g.unusable}`"
                    data-testid="side-unusable"
                  />
                </span>
              </button>
              <UButton
                class="rounded-none"
                variant="ghost"
                color="neutral"
                size="xs"
                icon="i-lucide-settings"
                :aria-label="`${g.name} の設定`"
                :disabled="fromConfig(g.name)"
                :title="fromConfig(g.name) ? 'center の config 由来の project は設定を持てない' : undefined"
                data-testid="session-settings-open"
                :data-name="g.name"
                @click="openSettings(g.name)"
              />
              <!-- center の config 由来の project は眠らせられない: 操作を出さない -->
              <UButton
                v-if="!fromConfig(g.name)"
                class="rounded-none"
                variant="ghost"
                color="neutral"
                size="xs"
                icon="i-lucide-moon"
                :aria-label="`${g.name} をスリープさせる`"
                :disabled="sleepButtonState(g).disabled"
                :title="sleepButtonState(g).title"
                data-testid="session-sleep"
                :data-name="g.name"
                @click="clickSleep(g, sleep, askSleep)"
              />
            </li>
          </ul>
        </nav>
        <PaneResizer
          label="セッション一覧の幅"
          :model-value="pane.side.value"
          :min="pane.sideMin.value"
          :max="pane.sideMax.value"
          @update:model-value="pane.setSide"
          @commit="pane.save"
          @reset="pane.resetSide"
        />
        <main
          v-if="selectedGroup"
          class="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)]"
          :style="{ gridTemplateColumns: `${pane.middle.value}px auto minmax(0,1fr)` }"
          data-testid="session-main"
        >
          <!-- middle: remote instruction tasks of the session, the Cork task list below them -->
          <div class="flex min-w-0 flex-col gap-4 overflow-y-auto p-4" data-testid="middle-col">
            <RemoteActivity :key="selectedGroup.name" :owner="selectedGroup.name" />
            <SessionColumn
              :key="selectedGroup.name"
              :group="selectedGroup"
              :threads="threads"
              :running="running"
              @open-thread="openThread"
            />
          </div>
          <PaneResizer
            label="中央列の幅"
            :model-value="pane.middle.value"
            :min="PANE_MIN.middle"
            :max="pane.middleMax.value"
            @update:model-value="pane.setMiddle"
            @commit="pane.save"
            @reset="pane.resetMiddle"
          />
          <!-- right: conversation history (the session's terminal) -->
          <div
            class="min-h-0 min-w-0 overflow-hidden"
            data-testid="right-col"
          >
            <div
              v-if="selectedGroup.unusable"
              class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm"
              role="status"
              data-testid="session-unusable"
            >
              <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
              <p class="font-semibold">このセッションは開けません（{{ selectedGroup.agentText ?? selectedGroup.agent }}）</p>
              <p class="whitespace-pre-wrap" data-testid="session-unusable-reason">{{ selectedGroup.unusable }}</p>
            </div>
            <TerminalView
              v-else
              :session="selectedGroup.name"
              :auth="selectedGroup.auth"
              :input-locked="selectedGroup.inputLocked"
              :startup-waiting="selectedGroup.startupWaiting"
              :agent-text="selectedGroup.agentText"
              :agent-tip="selectedGroup.agentTip"
              @relogin="loginOpen = true"
            />
          </div>
        </main>
        <main v-else class="min-h-0 min-w-0 flex-1 overflow-y-auto p-6">
          <div
            class="border-cork-border text-cork-muted flex flex-col items-center gap-3 border border-dashed py-10 text-sm"
          >
            <p>center にセッションが無い。名前を付けて作成する。</p>
            <UButton
              icon="i-lucide-user-plus"
              label="セッション追加"
              :disabled="!!addSessionDisabledReason"
              @click="addSessionOpen = true"
            />
          </div>
        </main>
        <SessionChangesPanel :session="selectedGroup?.name" :state="changes" :style="{ width: `${changesWidth}px` }" />
      </div>
      </div>
    </template>

    <ThreadModal
      v-if="activeTask && activeThread && dir"
      :key="activeTask.id"
      v-model:open="modalOpen"
      :task="activeTask"
      :thread="activeThread"
      :workspace="dir"
    />
    <UModal v-model:open="sleepAskOpen" :title="`${sleepAsk?.name ?? ''} をスリープさせる`" :description="sleepAsk?.message">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="sleep-confirm-cancel" @click="sleepAsk = null">やめる</UButton>
          <UButton color="warning" data-testid="sleep-confirm-continue" @click="confirmSleep">続けて眠らせる</UButton>
        </div>
      </template>
    </UModal>
    <AddSessionDialog
      v-if="addSessionOpen"
      v-model:open="addSessionOpen"
      :existing="centerList.sessions.map((s) => s.name)"
      @done="onSessionCreated"
    />
    <ProjectSettingsDialog
      v-if="settingsFor !== null"
      v-model:open="settingsDialogOpen"
      :name="settingsFor"
      :path="centerList.sessions.find((s) => s.name === settingsFor)?.path ?? null"
      :row="centerList.sessions.find((s) => s.name === settingsFor)"
      :existing="centerList.sessions.map((s) => s.name)"
      @renamed="onSessionRenamed"
      @updated="onSessionUpdated"
    />
    <LoginDialog
      v-if="loginOpen && selectedGroup"
      v-model:open="loginOpen"
      :session="selectedGroup.name"
      :auth="selectedGroup.auth"
      :login-error="selectedGroup.loginError"
      @done="onLoggedIn"
    />
    <SettingsDialog v-if="settingsOpen" v-model:open="settingsOpen" />
    <SettingsDialog v-if="centerOpen" v-model:open="centerOpen" view="center" :check-update-on-open="centerCheckOnOpen" :check-update-request="centerCheckRequest" />
    <ApprovalDialog v-if="approvalOpen" v-model:open="approvalOpen" />
  </div>
</template>
