<script setup lang="ts">
// The main screen shared by desktop and web: the two columns (session list | terminal) with the changes panel, how a
// session is picked, and the dialogs it opens (add session, approvals, re-login, project settings, sleep check, center,
// connection). The header is the caller's (slot `header`): each app shows its own controls and is handed what they need.
import { useElementSize } from "@vueuse/core";
// UI6: a `view: conversation` session is shown as a conversation (the parts are named here: no auto-import prefix guessing).
import ConversationView from "./conversation/ConversationView.vue";
import KeyboardNotice from "./KeyboardNotice.vue";
import StatusBar from "./conversation/StatusBar.vue";
import Composer from "./conversation/Composer.vue";
import TempChatKeyMarker from "./conversation/TempChatKeyMarker.vue";
import TempChatBand from "./conversation/TempChatBand.vue";
import TempChatClosed from "./conversation/TempChatClosed.vue";
import TempChatOpening from "./conversation/TempChatOpening.vue";
import { listNotice } from "../api/session-list-notice";
import { useTempChat } from "../composables/useTempChat";
import { useAgentColors } from "../composables/useAgentColors";
import { sessionIconColor, sessionIconLabel } from "../composables/agentView";
import { useConversationDrop } from "../composables/useConversationDrop";
import { useCenterOld, CENTER_OLD_NOTICE, TERMINAL_VIEW_NOTICE } from "../composables/useCenterOld";
import { STOP_ICON } from "../composables/stopButton";

const props = defineProps<{
  /** A session to show picked (web: the URL `/s/<name>` opened at PC width). Unset: the board picks as usual. */
  select?: string | null;
}>();
const emit = defineEmits<{
  /** The center this screen talks to may have changed: the connection came up or went, or a dialog that can change it closed. */
  centerMayChange: [];
  /** A row was clicked (the user opened that session). */
  open: [name: string];
}>();

const board = useBoard();
const { centerList, sessions, activityCounts } = board;
useAgentColors();
// UI8: a center without `protocolFeatures` / `conversation-v1` is old: one notice under the header; terminal sessions work as they are.
const { centerOld } = useCenterOld(() => unref(centerList).reachable);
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
  stop,
  stopping,
  wakeStopped,
  openSession,
} = useSessionBoard(board, { pick: () => (props.select ? { only: props.select } : "first") });
// Pick the asked-for session once the list has it (the URL may be opened before the first refresh).
watch(
  () => [props.select, sessions.value.some((g) => g.name === props.select)] as const,
  ([n, known]) => {
    if (n && known && selectedName.value !== n) openSession(n);
  },
  { immediate: true },
);
// The asked-for session is not on the center's list. Only said once the list was read from a reachable center
// (not while loading, nor while the center cannot be asked); no other session is shown in its place.
/** UI6: the selected session's row from the center (StatusBar reads activity / contextUsage / model from it). */
const selectedSessionInfo = computed(() => centerList.value.sessions.find((s) => s.name === selectedName.value) ?? null);
// 一時チャット: 中の ctx は一時チャットの値（main の値は出さない）。
const tempChat = useTempChat(() => selectedName.value ?? "", () => selectedSessionInfo.value?.agent, () => selectedSessionInfo.value?.capabilities?.tempChat);
const tempInfo = computed(() => (selectedSessionInfo.value ? { ...selectedSessionInfo.value, contextUsage: null, activity: null, activityAt: null, background: null } : null));
/** The center answered, but could not read some of its session records: a session may only be missing from the list. */
const notWhole = computed(() => listNotice(centerList.value) !== null);
const hiddenName = computed(() => props.select ?? selectedName.value);
const selectMissing = computed(
  () => !!props.select && centerList.value.reachable && centerList.value.rev >= 0 && !centerList.value.sessions.some((s) => s.name === props.select),
);
// Sleeping a session whose background work cannot be counted needs the user's go-ahead.
const sleepAsk = ref<{ name: string; message: string; proceed: () => void } | null>(null);
const sleepAskOpen = computed({ get: () => sleepAsk.value !== null, set: (v) => { if (!v) sleepAsk.value = null; } });
const askSleep = (name: string, message: string, proceed: () => void): void => {
  sleepAsk.value = { name, message, proceed };
};
// Stopping asks first: no handoff is made and the work in progress stops.
const stopAsk = ref<{ name: string; message: string; proceed: () => void } | null>(null);
const stopAskOpen = computed({ get: () => stopAsk.value !== null, set: (v) => { if (!v) stopAsk.value = null; } });
const askStop = (name: string, message: string, proceed: () => void): void => {
  stopAsk.value = { name, message, proceed };
};
const confirmStop = (): void => {
  const a = stopAsk.value;
  stopAsk.value = null;
  a?.proceed();
};
const confirmSleep = (): void => {
  const a = sleepAsk.value;
  sleepAsk.value = null;
  a?.proceed();
};
const changes = useSessionChanges(() => selectedGroup.value?.name);
/**
 * W77 (M-A): the session the re-login dialog was opened for. The dialog stays (not made again) while that session leaves
 * the list for a moment; only the user's 『要再ログイン』 opens it.
 */
const loginFor = ref<string | null>(null);
watch(loginOpen, (v) => {
  if (v && !loginFor.value) loginFor.value = selectedGroup.value?.name ?? null;
  if (!v) loginFor.value = null;
});
const loginRow = computed(() => centerList.value.sessions.find((s) => s.name === loginFor.value));
// The Changes panel shares the row's horizontal scroll and keeps a fixed width.
const changesWidth = 240;
const paneRow = ref<HTMLElement | null>(null);
const { width: paneRowWidth } = useElementSize(paneRow);
const pane = usePaneWidths(computed(() => Math.max(0, paneRowWidth.value - changesWidth)), ref(false), { middle: false });
// Approvals: the header's count is kept by the subscription while the app runs; the dialog shows the ledger.
const approvalsStore = useApprovals();
const approvalOpen = ref(false);

// "center を更新" (header / menu) also looks for a newer version once (the user asked for it): the dialog is told to
// (`checkUpdateOnOpen`). When the center dialog is already open, it goes to 状態 and checks again (`checkUpdateRequest`).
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
// The settings may point to another center: told whenever a dialog that can change it closes, or the connection changes.
watch(addSessionDisabledReason, () => emit("centerMayChange"));
watch([centerOpen, settingsOpen], ([c, s]) => {
  if (!c) centerCheckOnOpen.value = false;
  if (!c && !s) emit("centerMayChange");
});

let stopApprovals: (() => void) | undefined;
onMounted(() => (stopApprovals = approvalsStore.start()));
// UI9: a file dropped on a conversation session goes to its composer's attachments (not typed into the pty).
const conversationFrame = ref<HTMLElement | null>(null);
const conversationComposer = ref<InstanceType<typeof Composer> | null>(null);
const conversationDrop = useConversationDrop(conversationFrame, conversationComposer, () => selectedGroup.value?.inputLocked === true);
onBeforeUnmount(() => stopApprovals?.());

/** What the header needs: counts, the center's state, and the ways to open the dialogs. */
const header = computed(() => ({
  approvalCount: approvalsStore.pending.value.length,
  approvalAttention: approvalsStore.attentionCount.value,
  centerError: centerList.value.reachable ? null : centerList.value.reason,
  addSessionDisabledReason: addSessionDisabledReason.value,
  openAddSession: () => (addSessionOpen.value = true),
  openApprovals: () => (approvalOpen.value = true),
  openSettings: () => (settingsOpen.value = true),
  openCenter,
  openCenterUpdate,
}));

defineExpose({ openCenter, openCenterUpdate });
</script>

<template>
  <div class="flex h-[var(--app-h,100vh)] flex-col overflow-hidden bg-default text-default">
    <KeyboardCollapse>
      <slot name="header" v-bind="header" />
      <p v-if="centerOld" class="border-cork-border text-cork-muted border-b px-3 py-1 text-xs" data-testid="center-old-notice">{{ CENTER_OLD_NOTICE }}</p>
      <SessionListNotice :list="centerList" />
      <AgentsFirstRun v-if="!centerOld" :active="!centerOpen && !settingsOpen" />
    </KeyboardCollapse>
      <div ref="paneRow" class="flex min-h-0 min-w-0 flex-1 overflow-x-auto" data-testid="pane-row">
      <div class="flex min-h-0 flex-1" :style="{ minWidth: `calc(${pane.rowMin.value + changesWidth}px + var(--side-extra, 0px))` }">
        <nav aria-label="セッション一覧" class="shrink-0 overflow-y-auto" :style="{ width: `calc(${pane.side.value}px + var(--side-extra, 0px))` }">
          <UTooltip v-if="!centerList.reachable && !notWhole" :text="centerList.reason ?? 'center に問い合わせられなかった'">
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
            title="session ごとの作業状態（押すと絞り込み）"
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
                :class="[g.name === selectedName ? 'bg-cork-elevated font-semibold' : '', g.unusable ? 'flex-col items-stretch justify-center gap-y-1 px-2' : 'px-3']"
                @click="openSession(g.name), emit('open', g.name)"
              >
                <!-- 1 段目: 折り返さない箱。名前だけが残りの幅で切れる。claude だけの行は contents（箱を作らない） -->
                <div :class="g.unusable ? 'flex w-full min-w-0 items-center gap-1' : 'contents'" data-testid="side-row-line">
                  <UIcon name="i-lucide-terminal-square" class="size-4 shrink-0" :style="{ color: sessionIconColor(g) }" :title="g.agentTip" role="img" :aria-label="sessionIconLabel({ agentId: g.agentId, agent: g.agent, agentName: g.modelMark.agentName }, g.agentTip)" data-testid="side-agent-icon" :data-agent-color="sessionIconColor(g)" />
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
                <span v-if="g.unusable" class="flex min-w-0 flex-nowrap items-center gap-x-1 overflow-hidden" data-testid="side-row-badges">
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
              <!-- center の config 由来の project は眠らせられない: 操作を出さない。止まった session は、スリープの位置に「起こす」を出す（行の釦は設定 + 1 つのまま。「止める」は session の画面の釦） -->
              <UButton
                v-if="!fromConfig(g.name) && !wakeButtonShown(g)"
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
              <UButton
                v-else-if="!fromConfig(g.name) && wakeButtonShown(g)"
                class="rounded-none"
                variant="ghost"
                color="neutral"
                size="xs"
                icon="i-lucide-sun"
                :aria-label="`${g.name} を起こす`"
                title="起こす（前の会話の続きで起きる）"
                data-testid="session-wake"
                :data-name="g.name"
                @click="wakeStopped(g.name)"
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
          v-if="selectedGroup && !selectMissing"
          class="flex min-h-0 min-w-0 flex-1 flex-col"
          data-testid="session-main"
          :data-session="selectedGroup.name"
        >
          <KeyboardCollapse>
            <SessionBar
              :name="selectedGroup.name"
              :context-usage="selectedGroup.contextUsage"
              :unreachable="selectedGroup.unreachable"
              :reason="selectedGroup.reason"
              :instructions="selectedGroup.instructions"
              :model-mark="selectedGroup.modelMark"
            >
              <template v-if="selectedGroup.view === 'conversation' && !fromConfig(selectedGroup.name)" #actions>
                <UButton
                  v-if="!wakeButtonShown(selectedGroup)"
                  size="sm"
                  variant="soft"
                  color="neutral"
                  class="shrink-0 whitespace-nowrap"
                  :icon="STOP_ICON"
                  label="止める"
                  :disabled="stopButtonState(selectedGroup, stopping(selectedGroup.name)).disabled"
                  :title="stopButtonState(selectedGroup, stopping(selectedGroup.name)).title"
                  data-testid="conversation-stop"
                  @click="clickStop(selectedGroup, stop, askStop, stopping(selectedGroup.name))"
                />
                <UButton
                  v-else
                  size="sm"
                  variant="soft"
                  color="neutral"
                  class="shrink-0 whitespace-nowrap"
                  icon="i-lucide-sun"
                  label="起こす"
                  data-testid="conversation-wake"
                  @click="wakeStopped(selectedGroup.name)"
                />
              </template>
            </SessionBar>
          </KeyboardCollapse>
          <!-- the session's conversation (a terminal-view session only gets a notice) -->
          <div
            class="min-h-0 min-w-0 flex-1 overflow-hidden"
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
            <div
              v-else-if="selectedGroup.agentMissing"
              class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm"
              role="alert"
              data-testid="session-agent-missing"
            >
              <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
              <p class="font-semibold">このセッションの agent が見つからない</p>
              <p class="whitespace-pre-wrap" data-testid="session-agent-missing-reason">{{ selectedGroup.agentMissing }}</p>
              <UButton size="sm" variant="soft" label="session の設定を開く" data-testid="session-agent-missing-settings" @click="openSettings(selectedGroup.name)" />
            </div>
            <div
              v-else-if="selectedGroup.modelRefused"
              class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm"
              role="alert"
              data-testid="session-model-refused"
            >
              <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
              <p class="font-semibold">このセッションのモデルが使えない</p>
              <p class="whitespace-pre-wrap" data-testid="session-model-refused-reason">{{ selectedGroup.modelRefused }}</p>
              <UButton size="sm" variant="soft" label="session の設定を開く" data-testid="session-model-refused-settings" @click="openSettings(selectedGroup.name)" />
            </div>
            <div
              v-else-if="selectedGroup.view === 'conversation'"
              :key="selectedGroup.name"
              class="chat-surface dark flex h-full min-h-0 flex-col"
              data-testid="conversation-session"
              ref="conversationFrame"
              @dragover="conversationDrop.onDragOver"
              @drop="conversationDrop.onDrop"
            >
<template v-if="tempChat.isTemp.value">
                <KeyboardCollapse><TempChatBand :starting="tempChat.phase.value === 'starting'" @back="tempChat.back" /></KeyboardCollapse>
                <KeyboardCollapse><StatusBar :session="tempChat.key.value" :info="tempInfo" :auth="selectedGroup.auth" /></KeyboardCollapse>
                <TempChatClosed v-if="tempChat.closed.value" @reopen="tempChat.reopen" />
                <ConversationView v-else-if="tempChat.phase.value === 'active'" class="mb-2 min-h-0 flex-1 lg:mb-3" :session="tempChat.key.value" />
                <TempChatOpening v-else :failed="tempChat.phase.value === 'failed'" :seconds="tempChat.seconds.value" :reason="tempChat.failure.value?.reason" :retryable="tempChat.failure.value?.retryable" @reopen="tempChat.reopen" @back="tempChat.back" @cancel="tempChat.back" />
                <TempChatKeyMarker />
                <Composer :session="tempChat.key.value" :locked="selectedGroup.inputLocked" :temp-state="tempChat.closed.value ? 'closed' : tempChat.phase.value === 'starting' ? 'starting' : tempChat.phase.value === 'failed' ? 'failed' : null" :info="tempInfo" />
              </template>
              <div v-show="!tempChat.isTemp.value" class="flex min-h-0 flex-1 flex-col" data-testid="main-chat">
                <KeyboardCollapse><StatusBar :session="selectedGroup.name" :info="selectedSessionInfo" :auth="selectedGroup.auth" @relogin="loginOpen = true" /></KeyboardCollapse>
                <!-- 一時チャットの間は main の画面を残して購読だけを止める（http/1.1 の 1 host 6 本の上限で、送信の POST が待たされる） -->
                <KeyboardNotice :unreachable="selectedGroup.unreachable" :login-needed="selectedGroup.auth === 'login_required' || selectedGroup.auth === 'keychain_locked'" :center-old="centerOld" @relogin="loginOpen = true" />
                <ConversationView class="mb-2 min-h-0 flex-1 lg:mb-3" :session="selectedGroup.name" :paused="tempChat.isTemp.value" />
                <Composer ref="conversationComposer" :session="selectedGroup.name" :locked="selectedGroup.inputLocked" :info="selectedSessionInfo" :unreachable="selectedGroup.unreachable" :can-temp="tempChat.canOpen.value" @open-temp="tempChat.open" />
              </div>
            </div>
            <div v-else class="text-cork-muted flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm">
              <p role="status" data-testid="terminal-view-notice">{{ TERMINAL_VIEW_NOTICE }}</p>
              <!-- 案内だけで止めない: 設定（削除はその中）とスリープの入口を残す -->
              <div class="flex gap-2">
                <UButton size="sm" variant="soft" color="neutral" icon="i-lucide-settings" label="設定" :disabled="fromConfig(selectedGroup.name)" data-testid="terminal-view-settings" @click="openSettings(selectedGroup.name)" />
                <UButton
                  v-if="!fromConfig(selectedGroup.name)"
                  size="sm"
                  variant="soft"
                  color="neutral"
                  icon="i-lucide-moon"
                  label="スリープ"
                  :disabled="sleepButtonState(selectedGroup).disabled"
                  :title="sleepButtonState(selectedGroup).title"
                  data-testid="terminal-view-sleep"
                  @click="clickSleep(selectedGroup, sleep, askSleep)"
                />
                <UButton
                  v-if="!fromConfig(selectedGroup.name)"
                  size="sm"
                  variant="soft"
                  color="neutral"
                  :icon="STOP_ICON"
                  label="止める"
                  :disabled="stopButtonState(selectedGroup, stopping(selectedGroup.name)).disabled"
                  :title="stopButtonState(selectedGroup, stopping(selectedGroup.name)).title"
                  data-testid="terminal-view-stop"
                  @click="clickStop(selectedGroup, stop, askStop, stopping(selectedGroup.name))"
                />
                <UButton
                  v-if="!fromConfig(selectedGroup.name) && wakeButtonShown(selectedGroup)"
                  size="sm"
                  variant="soft"
                  color="neutral"
                  icon="i-lucide-sun"
                  label="起こす"
                  data-testid="terminal-view-wake"
                  @click="wakeStopped(selectedGroup.name)"
                />
              </div>
            </div>
          </div>
        </main>
        <main v-else-if="selectMissing" class="min-h-0 min-w-0 flex-1 overflow-y-auto p-6" role="alert" data-testid="session-missing">
          <div class="border-cork-border text-cork-muted flex flex-col items-center gap-2 border border-dashed py-10 text-sm">
            <template v-if="notWhole">
              <p class="text-default font-semibold">今は開けません</p>
              <p class="break-all">「{{ select }}」は今、一覧に出ていません。記録が直ると、続きから使えます</p>
            </template>
            <template v-else>
              <p class="text-default font-semibold">その session は無い</p>
              <p class="break-all">「{{ select }}」は center のセッション一覧に無い。一覧から選び直してほしい。</p>
            </template>
          </div>
        </main>
        <!-- the list is not whole (the line under the header says why): the open session is only missing from it, and "no session" is not known -->
        <main v-else-if="notWhole" class="min-h-0 min-w-0 flex-1 overflow-y-auto p-6" role="status" data-testid="session-hidden">
          <div class="border-cork-border text-cork-muted flex flex-col items-center gap-2 border border-dashed py-10 text-sm">
            <p class="text-default font-semibold">{{ hiddenName ? "今は開けません" : "開けるセッションがありません" }}</p>
            <p v-if="hiddenName" class="break-all">「{{ hiddenName }}」は今、一覧に出ていません。記録が直ると、続きから使えます</p>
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

    <UModal v-model:open="sleepAskOpen" :title="`${sleepAsk?.name ?? ''} をスリープさせる`" :description="sleepAsk?.message">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="sleep-confirm-cancel" @click="sleepAsk = null">やめる</UButton>
          <UButton color="warning" data-testid="sleep-confirm-continue" @click="confirmSleep">続けて眠らせる</UButton>
        </div>
      </template>
    </UModal>
    <UModal v-model:open="stopAskOpen" :title="`${stopAsk?.name ?? ''} を止める`" :description="stopAsk?.message">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="stop-confirm-cancel" @click="stopAsk = null">やめる</UButton>
          <UButton color="warning" data-testid="stop-confirm-continue" @click="confirmStop">止める</UButton>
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
    <AgentReloginDialog
      v-if="loginOpen && loginFor"
      v-model:open="loginOpen"
      :session="loginFor"
      :rows="centerList.sessions"
      :auth="loginRow?.auth ?? null"
      :login-error="loginRow?.loginError ?? null"
      @done="onLoggedIn"
    />
    <SettingsDialog v-if="settingsOpen" v-model:open="settingsOpen" />
    <SettingsDialog v-if="centerOpen" v-model:open="centerOpen" view="center" :check-update-on-open="centerCheckOnOpen" :check-update-request="centerCheckRequest" />
    <ApprovalDialog v-if="approvalOpen" v-model:open="approvalOpen" />
  </div>
</template>
