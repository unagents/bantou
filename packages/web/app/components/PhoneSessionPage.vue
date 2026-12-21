<script setup lang="ts">
// Phone screen, level 2: one session's terminal (design 7.1). On top: back + the session bar (name, ctx, marks, remote);
// under it the session's tools (settings, sleep, re-login), each opening a full-screen dialog, and the tabs (chat /
// Changes) that switch the body between the terminal and the session's changes. The terminal
// is the shared TerminalView (attach comes with it). The parts are the PC width's own; only the layout differs.
// At PC width the URL opens the main screen with this session picked.
// Mounted only below the PC width (pages/s/[name].vue), so its board never runs beside MainBoard's.
// UI7: a `view: conversation` session shows the conversation (status bar + conversation + composer) instead of the terminal,
// as the PC width does; nothing is sent to a pty (no holdSize / resize), and the keyboard follow keeps the composer and the
// conversation's bottom right above the keyboard (the conversation view keeps its bottom when its height shrinks).
import ConversationView from "../../../ui/components/conversation/ConversationView.vue";
import StatusBar from "../../../ui/components/conversation/StatusBar.vue";
import Composer from "../../../ui/components/conversation/Composer.vue";
import TempChatKeyMarker from "../../../ui/components/conversation/TempChatKeyMarker.vue";
import TempChatBand from "../../../ui/components/conversation/TempChatBand.vue";
import TempChatClosed from "../../../ui/components/conversation/TempChatClosed.vue";
import TempChatOpening from "../../../ui/components/conversation/TempChatOpening.vue";
import { useTempChat } from "../../../ui/composables/useTempChat";
import { useConversationDrop } from "../../../ui/composables/useConversationDrop";
import { useAgentColors } from "../../../ui/composables/useAgentColors";

import { TERMINAL_VIEW_NOTICE } from "../../../ui/composables/useCenterOld";
import { STOP_ICON } from "../../../ui/composables/stopButton";
import { listNotice } from "../../../ui/api/session-list-notice";

import type { Ref } from "vue";

const props = defineProps<{ name: string }>();
const name = computed(() => props.name);
// The center's list (kept in step by the shared refresh) says whether input is held right after the session was woken.
const board = useBoard();
const { centerList } = board;
useAgentColors();
const { centerOld } = useCenterOld(() => centerList.value.reachable);
const { selectedGroup, openSession, settingsFor, settingsDialogOpen, openSettings, fromConfig, onSessionRenamed, onSessionUpdated, loginOpen, onLoggedIn, sleep, stop, stopping, wakeStopped } =
  useSessionBoard(board, { pick: () => ({ only: name.value }) });
// Opening the page picks the session (a sleeping one is woken, as on the PC width).
watch(
  () => [name.value, centerList.value.sessions.some((s) => s.name === name.value)] as const,
  ([n, known]) => {
    if (n && known) openSession(n);
  },
  { immediate: true },
);
// The session is not on the center's list: only said once the list was read from a reachable center (not while
// loading, nor while the center cannot be asked). The terminal is then not attached.
const missing = computed(() => centerList.value.reachable && centerList.value.rev >= 0 && !centerList.value.sessions.some((s) => s.name === name.value));
/** The center could not read some of its session records: this one may only be missing from the list. */
const notWhole = computed(() => listNotice(centerList.value) !== null);
const row = computed(() => centerList.value.sessions.find((x) => x.name === name.value));
const group = computed(() => (selectedGroup.value?.name === name.value ? selectedGroup.value : null));
const inputLocked = computed(() => row.value?.inputLocked === true);
const startupWait = computed(() => startupWaiting(row.value));
const unusable = computed(() => agentUnusable(row.value));
// W54: the session's named agent cannot be found (the center keeps it in error with the reason)
const agentGone = computed(() => agentMissing(row.value));
const modelGone = computed(() => modelRefused(row.value));
const agentText = computed(() => agentMarkText(row.value));
const tip = computed(() => (row.value ? agentTip(row.value) : ""));
const auth = computed(() => row.value?.auth ?? null);
const conversation = computed(() => row.value?.view === "conversation");
// 一時チャット: 中の ctx は一時チャットの値（main の値は出さない）。
const tempChat = useTempChat(() => name.value, () => row.value?.agent, () => row.value?.capabilities?.tempChat);
const tempInfo = computed(() => (row.value ? { ...row.value, contextUsage: null, activity: null, activityAt: null, background: null } : null));
const loginNeeded = computed(() => auth.value === "login_required" || auth.value === "keychain_locked");
// UI9: a file dropped on the conversation goes to the composer's attachments (not typed into the pty).
const conversationFrame = ref<HTMLElement | null>(null);
const conversationComposer = ref<InstanceType<typeof Composer> | null>(null);
const conversationDrop = useConversationDrop(conversationFrame, conversationComposer, () => inputLocked.value);

const changes = useSessionChanges(() => name.value);
// The body's tab (page state, not in the URL); another session's page starts on the chat. The terminal stays mounted
// (v-show) so its attach is kept; shown again, its ResizeObserver fits it to the size it then has.
const tab = ref<"chat" | "changes">("chat");
watch(name, () => (tab.value = "chat"));
// The on-screen keyboard: the page is pinned to the part of the screen it leaves visible (header and tabs stay on screen,
// the chat's bottom sits right above the keyboard). While the keyboard is in, the terminal keeps its cols / rows (nothing is
// sent to the pty, so another viewer of the session is not squeezed) and shows its bottom inside the shorter chat.
const keyboardBox = useKeyboardFollow();
// While it is in and the composer has the focus, what is above the conversation slides up and out (app.vue decides, one reading
// of the viewport); the page's top then keeps the device's safe area clear of the conversation's text.
const kbdHidden = inject<Readonly<Ref<boolean>>>("keyboardHidden", ref(false));
const pageStyle = computed(() =>
  keyboardBox.value
    ? {
        position: "fixed" as const,
        left: "0",
        right: "0",
        top: `${keyboardBox.value.top}px`,
        height: `${keyboardBox.value.height}px`,
        paddingTop: kbdHidden.value ? "env(safe-area-inset-top)" : undefined,
      }
    : undefined,
);
// Top row: back | slide (name face <-> actions face) | toggle. Always starts on the name face (not remembered; the page
// is remounted per session by pages/s/[name].vue's key or reset here on a name change).
const actionsOpen = ref(false);
watch(name, () => (actionsOpen.value = false));
function setActions(v: boolean) {
  actionsOpen.value = v;
}
// Back from the keyboard, the top row shows the name face (the actions face is not left open).
watch(kbdHidden, (h) => {
  if (h) actionsOpen.value = false;
});
const slideViewport = ref<HTMLElement | null>(null);
const dragging = ref(false);
const dragDx = ref(0);
// At rest the track sits by a share of its own width (rotation / keyboard / width changes keep the right face);
// only while a finger moves it is in px (measured when the finger went down).
let dragW = 0;
const trackStyle = computed(() => {
  if (!dragging.value) return { transform: actionsOpen.value ? "translateX(-50%)" : "translateX(0)" };
  const base = actionsOpen.value ? -dragW : 0;
  const px = Math.min(0, Math.max(-dragW, base + dragDx.value));
  return { transform: `translateX(${px}px)` };
});
let touch: { x: number; y: number; t: number; mode: "" | "h" | "v" } | null = null;
let swallowClick = false;
let swallowTimer: ReturnType<typeof setTimeout> | null = null;
function onSlideStart(e: TouchEvent) {
  const t = e.touches[0];
  if (!t || e.touches.length !== 1) return;
  swallowClick = false;
  dragW = slideViewport.value?.clientWidth ?? 0;
  touch = { x: t.clientX, y: t.clientY, t: Date.now(), mode: "" };
}
function onSlideMove(e: TouchEvent) {
  const t = e.touches[0];
  if (!touch || !t) return;
  const dx = t.clientX - touch.x;
  const dy = t.clientY - touch.y;
  if (touch.mode === "") {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    touch.mode = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
    if (touch.mode === "h") dragging.value = true;
  }
  if (touch.mode === "h") {
    dragDx.value = dx;
    if (e.cancelable) e.preventDefault();
  }
}
function onSlideEnd(e: TouchEvent) {
  const s = touch;
  touch = null;
  if (!s || s.mode !== "h") {
    dragging.value = false;
    return;
  }
  const w = slideViewport.value?.clientWidth ?? 0;
  const dx = dragDx.value;
  const dt = Math.max(1, Date.now() - s.t);
  const fast = Math.abs(dx) / dt > 0.5 && Math.abs(dx) >= 20;
  if (Math.abs(dx) >= Math.max(40, w * 0.25) || fast) {
    if (dx < 0) setActions(true);
    else if (dx > 0) setActions(false);
  }
  dragging.value = false;
  dragDx.value = 0;
  swallowClick = true;
  if (swallowTimer) clearTimeout(swallowTimer);
  swallowTimer = setTimeout(() => (swallowClick = false), 400);
  if (e.cancelable) e.preventDefault();
}
function onSlideCancel() {
  touch = null;
  dragging.value = false;
  dragDx.value = 0;
}
function onSlideClick(e: MouseEvent) {
  if (swallowClick) {
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  }
}
const stacked = computed(() => loginNeeded.value);
const changesCount = computed(() => (changes.value.status === "ready" ? changes.value.changes.length : 0));

// Sleeping a session whose background work cannot be counted needs the user's go-ahead (as on the PC width).
const sleepAsk = ref<{ message: string; proceed: () => void } | null>(null);
const sleepAskOpen = computed({ get: () => sleepAsk.value !== null, set: (v) => { if (!v) sleepAsk.value = null; } });
const sleepState = computed(() => (group.value ? sleepButtonState(group.value) : { disabled: true, title: undefined }));
function clickSleepHere() {
  if (group.value) clickSleep(group.value, sleep, (_n, message, proceed) => (sleepAsk.value = { message, proceed }));
}
const stopAsk = ref<{ name: string; message: string; proceed: () => void } | null>(null);
const stopAskOpen = computed({ get: () => stopAsk.value !== null, set: (v) => { if (!v) stopAsk.value = null; } });
const stopState = computed(() => (group.value ? stopButtonState(group.value, stopping(group.value.name)) : { disabled: true, title: undefined }));
function clickStopHere() {
  if (group.value) clickStop(group.value, stop, (n, message, proceed) => (stopAsk.value = { name: n, message, proceed }), stopping(group.value.name));
}
function confirmStop() {
  const a = stopAsk.value;
  stopAsk.value = null;
  a?.proceed();
}
function confirmSleep() {
  const a = sleepAsk.value;
  sleepAsk.value = null;
  a?.proceed();
}
// A rename moves the page to the new name.
function renamed(from: string, to: string) {
  onSessionRenamed(from, to);
  if (from === name.value) void navigateTo(`/s/${encodeURIComponent(to)}`, { replace: true });
}
</script>

<template>
  <div class="bg-default text-default flex h-dvh flex-col overflow-hidden" :style="pageStyle" data-testid="phone-session-page" :data-keyboard-follow="keyboardBox ? '' : undefined">
    <KeyboardCollapse>
    <div class="after:bg-cork-border relative flex h-11 shrink-0 items-stretch after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:content-['']" data-testid="phone-session-top">
      <NuxtLink to="/" class="hover:bg-cork-elevated flex w-11 shrink-0 items-center justify-center" aria-label="一覧へ戻る" data-testid="web-back">
        <UIcon name="i-lucide-arrow-left" class="size-5" aria-hidden="true" />
      </NuxtLink>
      <div
        class="flex min-w-0 flex-1 items-stretch"
        style="touch-action: pan-y"
        @touchstart.passive="onSlideStart"
        @touchmove="onSlideMove"
        @touchend="onSlideEnd"
        @touchcancel="onSlideCancel"
        @pointerdown.capture="swallowClick = false"
        @click.capture="onSlideClick"
      >
      <div
        ref="slideViewport"
        class="relative min-w-0 flex-1 overflow-hidden"
        data-testid="phone-header-slide"
        :data-face="actionsOpen ? 'actions' : 'name'"
      >
        <div class="flex h-full w-[200%]" :class="dragging ? '' : 'phone-slide-anim'" :style="trackStyle" data-testid="phone-header-track">
          <div class="flex h-full w-1/2 min-w-0 items-center" :inert="actionsOpen" data-testid="phone-header-name-face">
            <SessionActivityMark v-if="group?.activity" class="ml-2 mr-2 shrink-0" :activity="group.activity" :waiting-reply="group.remoteWaiting" :issues="group.remoteIssues" data-testid="phone-session-activity" />
            <SessionBar
              class="min-w-0 flex-1"
              :name="name"
              :context-usage="row?.contextUsage ?? null"
              :unreachable="group ? group.unreachable : !centerList.reachable"
              :reason="group ? group.reason : centerList.reason"
              :instructions="row?.instructions ?? false"
              :model-mark="loginNeeded ? null : (row ?? null)"
              phone
            />
            <UButton
              v-if="loginNeeded"
              variant="ghost"
              :color="auth === 'keychain_locked' ? 'error' : 'warning'"
              icon="i-lucide-key-round"
              aria-label="再ログイン"
              class="size-11 shrink-0 justify-center rounded-none p-0"
              data-testid="phone-relogin-face"
              @click="loginOpen = true"
            />
          </div>
          <div class="flex h-full w-1/2 min-w-0 items-stretch" :inert="!actionsOpen" data-testid="phone-session-tools">
            <UButton
              variant="ghost"
              color="neutral"
              icon="i-lucide-settings"
              label="設定"
              class="min-h-11 min-w-0 flex-1 justify-center gap-1 rounded-none px-1 text-xs max-[389px]:flex-col max-[389px]:!gap-0.5 max-[389px]:!text-[10px] max-[389px]:leading-tight" :class="[stacked ? 'flex-col !gap-0.5 !text-[10px] leading-tight' : '', loginNeeded ? 'max-[359px]:!px-0.5' : '']"
              :disabled="fromConfig(name)"
              data-testid="session-settings-open"
              :data-name="name"
              @click="openSettings(name)"
            />
            <UButton
              v-if="!fromConfig(name)"
              variant="ghost"
              color="neutral"
              icon="i-lucide-moon"
              label="スリープ"
              :aria-label="`${name} をスリープさせる`"
              class="min-h-11 min-w-0 flex-1 justify-center gap-1 rounded-none px-1 text-xs max-[389px]:flex-col max-[389px]:!gap-0.5 max-[389px]:!text-[10px] max-[389px]:leading-tight" :class="[stacked ? 'flex-col !gap-0.5 !text-[10px] leading-tight' : '', loginNeeded ? 'max-[359px]:!px-0.5' : '']"
              :disabled="sleepState.disabled"
              :title="sleepState.title"
              data-testid="session-sleep"
              :data-name="name"
              @click="clickSleepHere"
            />
            <!-- one icon-only slot for the power action (止める for a running session, 起こす for a stopped one), so the labelled buttons stay as many as before it -->
            <UButton
              v-if="!fromConfig(name) && group && wakeButtonShown(group)"
              variant="ghost"
              color="neutral"
              icon="i-lucide-sun"
              :aria-label="`${name} を起こす`"
              title="起こす"
              class="min-h-11 w-10 shrink-0 justify-center rounded-none p-0" :class="loginNeeded ? 'max-[359px]:w-8' : ''"
              data-testid="session-wake"
              :data-name="name"
              @click="wakeStopped(name)"
            />
            <UButton
              v-else-if="!fromConfig(name)"
              variant="ghost"
              color="neutral"
              :icon="STOP_ICON"
              :aria-label="`${name} を止める`"
              :title="stopState.title"
              class="min-h-11 w-10 shrink-0 justify-center rounded-none p-0" :class="loginNeeded ? 'max-[359px]:w-8' : ''"
              :disabled="stopState.disabled"
              data-testid="session-stop"
              :data-name="name"
              @click="clickStopHere"
            />
            <SessionRemoteButton :name="name" size="sm" class="min-h-11 min-w-0 flex-1 justify-center gap-1 rounded-none px-1 text-xs max-[389px]:flex-col max-[389px]:!gap-0.5 max-[389px]:!text-[10px] max-[389px]:leading-tight" :class="[stacked ? 'flex-col !gap-0.5 !text-[10px] leading-tight' : '', loginNeeded ? 'max-[359px]:flex-none max-[359px]:!px-0.5' : '']" />
            <UButton
              v-if="loginNeeded"
              variant="ghost"
              :color="auth === 'keychain_locked' ? 'error' : 'warning'"
              icon="i-lucide-key-round"
              label="再ログイン"
              class="min-h-11 min-w-0 flex-1 flex-col justify-center !gap-0.5 rounded-none px-1 !text-[10px] leading-tight max-[359px]:flex-none max-[359px]:!px-0"
              data-testid="phone-relogin-open"
              @click="loginOpen = true"
            />
          </div>
        </div>
      </div>
      <button
        type="button"
        class="hover:bg-cork-elevated flex w-11 shrink-0 items-center justify-center"
        :aria-label="actionsOpen ? '名前に戻す' : '操作を出す'"
        :aria-expanded="actionsOpen"
        data-testid="phone-header-toggle"
        @click="setActions(!actionsOpen)"
      >
        <UIcon :name="actionsOpen ? 'i-lucide-chevron-right' : 'i-lucide-chevron-left'" class="size-5" aria-hidden="true" />
      </button>
      </div>
    </div>
    <p v-if="centerOld" class="border-cork-border text-cork-muted shrink-0 border-b px-3 py-1 text-xs" data-testid="center-old-notice">{{ CENTER_OLD_NOTICE }}</p>
    <nav class="border-cork-border flex shrink-0 border-b text-sm" role="tablist" data-testid="phone-session-tabs">
      <button
        v-for="t in ([['chat', 'チャット'], ['changes', 'Changes']] as const)"
        :key="t[0]"
        type="button"
        role="tab"
        class="min-h-11 flex-1 px-3"
        :class="tab === t[0] ? 'border-cork-accent border-b-2 font-semibold' : 'text-cork-muted'"
        :aria-selected="tab === t[0]"
        :data-testid="`phone-tab-${t[0]}`"
        @click="tab = t[0]"
      >
        {{ t[1] }}<span v-if="t[0] === 'changes' && changesCount > 0" class="ml-1 tabular-nums" data-testid="phone-tab-changes-count">{{ changesCount }}</span>
      </button>
    </nav>
    </KeyboardCollapse>
    <KeyboardNotice :unreachable="group ? group.unreachable : !centerList.reachable" :login-needed="loginNeeded" :center-old="centerOld" @relogin="loginOpen = true" />
    <!-- not for a session that is there while only others' records are unreadable: its own page is whole -->
    <SessionListNotice v-if="missing || !centerList.reachable" :list="centerList" />
    <div v-if="tab === 'changes'" class="min-h-0 min-w-0 flex-1 overflow-y-auto" data-testid="phone-pane-changes">
      <SessionChangesPanel :session="name" :state="changes" fullscreen class="w-full" />
    </div>
    <main v-show="tab === 'chat'" class="min-h-0 flex-1" data-testid="terminal-page">
      <div v-if="missing" class="text-cork-muted flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm" role="alert" data-testid="session-missing">
        <template v-if="notWhole">
          <p class="text-default font-semibold">今は開けません</p>
          <p class="break-all">「{{ name }}」は今、一覧に出ていません。記録が直ると、続きから使えます</p>
        </template>
        <template v-else>
          <p class="text-default font-semibold">その session は無い</p>
          <p class="break-all">「{{ name }}」は center のセッション一覧に無い。</p>
        </template>
        <UButton to="/" icon="i-lucide-arrow-left" label="一覧へ戻る" data-testid="session-missing-back" />
      </div>
      <div v-else-if="unusable" class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm" role="status" data-testid="session-unusable">
        <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
        <p class="font-semibold">このセッションは開けません（{{ agentText }}）</p>
        <p class="whitespace-pre-wrap" data-testid="session-unusable-reason">{{ unusable }}</p>
      </div>
      <div v-else-if="agentGone" class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm" role="alert" data-testid="session-agent-missing">
        <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
        <p class="font-semibold">このセッションの agent が見つからない</p>
        <p class="whitespace-pre-wrap" data-testid="session-agent-missing-reason">{{ agentGone }}</p>
        <UButton size="sm" variant="soft" label="session の設定を開く" data-testid="session-agent-missing-settings" @click="openSettings(name)" />
      </div>
      <div v-else-if="modelGone" class="text-cork-muted flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm" role="alert" data-testid="session-model-refused">
        <UIcon name="i-lucide-triangle-alert" class="text-warning size-6" aria-hidden="true" />
        <p class="font-semibold">このセッションのモデルが使えない</p>
        <p class="whitespace-pre-wrap" data-testid="session-model-refused-reason">{{ modelGone }}</p>
        <UButton size="sm" variant="soft" label="session の設定を開く" data-testid="session-model-refused-settings" @click="openSettings(name)" />
      </div>
      <!-- The terminal is attached only to a session on the center's list (or while the list cannot be asked). -->
      <p v-else-if="!row && centerList.reachable" class="text-cork-muted p-4 text-sm" data-testid="session-loading">読み込み中…</p>
      <div
        v-else-if="conversation"
        :key="name"
        class="chat-surface dark flex h-full min-h-0 min-w-0 flex-col"
        data-testid="conversation-session"
        ref="conversationFrame"
        @dragover="conversationDrop.onDragOver"
        @drop="conversationDrop.onDrop"
      >
<template v-if="tempChat.isTemp.value">
          <KeyboardCollapse><TempChatBand :starting="tempChat.phase.value === 'starting'" @back="tempChat.back" /></KeyboardCollapse>
          <KeyboardCollapse><StatusBar :session="tempChat.key.value" :info="tempInfo" phone /></KeyboardCollapse>
          <TempChatClosed v-if="tempChat.closed.value" @reopen="tempChat.reopen" />
          <ConversationView v-else-if="tempChat.phase.value === 'active'" class="mb-2 min-h-0 flex-1 lg:mb-3" :session="tempChat.key.value" />
          <TempChatOpening v-else :failed="tempChat.phase.value === 'failed'" :seconds="tempChat.seconds.value" :reason="tempChat.failure.value?.reason" :retryable="tempChat.failure.value?.retryable" @reopen="tempChat.reopen" @back="tempChat.back" @cancel="tempChat.back" />
          <TempChatKeyMarker />
                <Composer :session="tempChat.key.value" :locked="inputLocked" :temp-state="tempChat.closed.value ? 'closed' : tempChat.phase.value === 'starting' ? 'starting' : tempChat.phase.value === 'failed' ? 'failed' : null" :info="tempInfo" />
        </template>
        <div v-show="!tempChat.isTemp.value" class="flex min-h-0 flex-1 flex-col" data-testid="main-chat">
          <KeyboardCollapse><StatusBar :session="name" :info="row ?? null" phone /></KeyboardCollapse>
          <ConversationView class="mb-2 min-h-0 flex-1 lg:mb-3" :session="name" :paused="tempChat.isTemp.value" />
          <Composer ref="conversationComposer" :session="name" :locked="inputLocked" :info="row ?? null" :unreachable="group ? group.unreachable : !centerList.reachable" :can-temp="tempChat.canOpen.value" @open-temp="tempChat.open" />
        </div>
      </div>
      <div v-else class="text-cork-muted flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <p role="status" data-testid="terminal-view-notice">{{ TERMINAL_VIEW_NOTICE }}</p>
        <!-- 案内だけで止めない: 設定（削除はその中）とスリープの入口を残す -->
        <div class="flex gap-2">
          <UButton size="sm" variant="soft" color="neutral" icon="i-lucide-settings" label="設定" :disabled="fromConfig(name)" data-testid="terminal-view-settings" @click="openSettings(name)" />
          <UButton v-if="!fromConfig(name)" size="sm" variant="soft" color="neutral" icon="i-lucide-moon" label="スリープ" :disabled="sleepState.disabled" :title="sleepState.title" data-testid="terminal-view-sleep" @click="clickSleepHere" />
        </div>
      </div>
    </main>

    <UModal v-model:open="stopAskOpen" :title="`${name} を止める`" :description="stopAsk?.message">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="stop-confirm-cancel" @click="stopAsk = null">やめる</UButton>
          <UButton color="warning" data-testid="stop-confirm-continue" @click="confirmStop">止める</UButton>
        </div>
      </template>
    </UModal>
    <UModal v-model:open="sleepAskOpen" :title="`${name} をスリープさせる`" :description="sleepAsk?.message">
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" data-testid="sleep-confirm-cancel" @click="sleepAsk = null">やめる</UButton>
          <UButton color="warning" data-testid="sleep-confirm-continue" @click="confirmSleep">続けて眠らせる</UButton>
        </div>
      </template>
    </UModal>
    <ProjectSettingsDialog
      v-if="settingsFor !== null"
      v-model:open="settingsDialogOpen"
      :name="settingsFor"
      :path="centerList.sessions.find((s) => s.name === settingsFor)?.path ?? null"
      :row="centerList.sessions.find((s) => s.name === settingsFor)"
      :existing="centerList.sessions.map((s) => s.name)"
      @renamed="renamed"
      @updated="onSessionUpdated"
    />
    <AgentReloginDialog v-if="loginOpen" v-model:open="loginOpen" :session="name" :rows="centerList.sessions" :auth="auth" :login-error="row?.loginError ?? null" @done="onLoggedIn" />
  </div>
</template>

<style scoped>
.phone-slide-anim {
  transition: transform 200ms ease;
}
@media (prefers-reduced-motion: reduce) {
  .phone-slide-anim {
    transition: none;
  }
}
</style>
