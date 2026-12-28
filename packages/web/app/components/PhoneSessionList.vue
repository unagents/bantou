<script setup lang="ts">
import { fetchHealth, type WebHealth } from "~/utils/health";
import { isAccessDenied, onAccessDenied } from "~/tauri/session-watch";

// Phone screen, level 1: the center's session list (design 7.1). The selection / filter state is the shared
// composable the desktop's 3 columns use; only the layout is the web's own. A row leads to the session's page (`/s/:name`).
// The tab "server / cap" shows the servers and the caps' state as cards.
// Mounted only below the PC width (pages/index.vue), so its board and approvals subscription never run beside MainBoard's.
const tab = ref<"session" | "server">("session");
// Reloading did not bring the session back (a 403 a login cannot fix): say so instead of looping.
const denied = ref(isAccessDenied());
let stopDenied: (() => void) | null = null;
onMounted(() => (stopDenied = onAccessDenied((d) => (denied.value = d))));
onBeforeUnmount(() => stopDenied?.());

// The PC width's dialogs, opened from the header: add session, approvals (with the waiting count), the center's screen.
const addOpen = ref(false);
const approvalOpen = ref(false);
const centerOpen = ref(false);
const approvals = useApprovals();
let stopApprovals: (() => void) | undefined;
onMounted(() => (stopApprovals = approvals.start()));
onBeforeUnmount(() => stopApprovals?.());

import { useAgentColors } from "../../../ui/composables/useAgentColors";
import { sessionIconColor, sessionIconLabel } from "../../../ui/composables/agentView";
import { listNotice } from "../../../ui/api/session-list-notice";

const board = useBoard();
const { centerList, activityCounts } = board;
useAgentColors();
const { centerOld } = useCenterOld(() => centerList.value.reachable);
const { sideRows, activityFilter, toggleFilter, addSessionDisabledReason, onSessionCreated } = useSessionBoard(board, { pick: () => "none" });

onMounted(() => void board.refresh());

const loaded = computed(() => centerList.value.rev >= 0 || !centerList.value.reachable);
const sessionCount = computed(() => board.sessions.value.length);

// Why the center cannot be asked: the backend knows ("no-target": nothing to connect to yet).
const health = ref<WebHealth | null>(null);
watch(
  () => centerList.value.reachable,
  async (ok) => {
    health.value = ok ? null : await fetchHealth();
  },
  { immediate: true },
);
const noTarget = computed(() => health.value?.status === "no-target");
const reason = computed(() => health.value?.reason ?? centerList.value.reason);
/** The center answered, but could not read some of its session records (the line under the header says it): not "cannot connect", and "no session" is not known. */
const notWhole = computed(() => listNotice(centerList.value) !== null);
</script>

<template>
  <div class="bg-default text-default flex h-dvh flex-col overflow-hidden">
    <WebHeader title="bantou" :unreachable="loaded && !centerList.reachable && !noTarget && !notWhole">
      <UButton
        size="lg"
        variant="ghost"
        color="neutral"
        icon="i-lucide-user-plus"
        class="min-h-11 min-w-11 justify-center"
        aria-label="セッション追加"
        :disabled="!!addSessionDisabledReason"
        :title="addSessionDisabledReason ?? undefined"
        data-testid="open-add-session"
        @click="addOpen = true"
      />
      <UButton
        size="lg"
        variant="ghost"
        :color="approvals.pending.value.length ? 'warning' : 'neutral'"
        icon="i-lucide-bell"
        class="min-h-11 min-w-11 justify-center"
        :aria-label="`承認 ${approvals.pending.value.length}`"
        data-testid="open-approvals"
        :data-count="approvals.pending.value.length"
        @click="approvalOpen = true"
      >
        <span v-if="approvals.pending.value.length" class="text-xs tabular-nums" data-testid="open-approvals-count">{{ approvals.pending.value.length }}</span>
      </UButton>
      <UButton size="lg" variant="ghost" color="neutral" icon="i-lucide-server" class="min-h-11 min-w-11 justify-center" aria-label="center" data-testid="open-center" @click="centerOpen = true" />
    </WebHeader>
    <SettingsDialog v-if="centerOpen" v-model:open="centerOpen" view="center" />
    <ApprovalDialog v-if="approvalOpen" v-model:open="approvalOpen" />
    <AddSessionDialog v-if="addOpen" v-model:open="addOpen" :existing="centerList.sessions.map((s) => s.name)" @done="onSessionCreated" />
    <p v-if="centerOld" class="border-cork-border text-cork-muted shrink-0 border-b px-3 py-1 text-xs" data-testid="center-old-notice">{{ CENTER_OLD_NOTICE }}</p>
    <SessionListNotice :list="centerList" />
    <nav class="border-cork-border flex shrink-0 border-b text-sm" role="tablist" data-testid="web-tabs">
      <button
        v-for="t in ([['session', 'session'], ['server', 'server・cap']] as const)"
        :key="t[0]"
        type="button"
        role="tab"
        class="min-h-11 flex-1 px-3"
        :class="tab === t[0] ? 'border-cork-accent border-b-2 font-semibold' : 'text-cork-muted'"
        :aria-selected="tab === t[0]"
        :data-testid="`tab-${t[0]}`"
        @click="tab = t[0]"
      >
        {{ t[1] }}
      </button>
    </nav>
    <main v-if="tab === 'server'" class="min-h-0 flex-1 overflow-y-auto" data-testid="server-cap-page">
      <ServerCapCards />
    </main>
    <main v-else class="min-h-0 flex-1 overflow-y-auto" data-testid="session-list-page">
      <AgentsFirstRun v-if="!centerOld && loaded && !denied && !noTarget" :active="!centerOpen" />
      <div v-if="denied" class="p-4 text-sm" role="alert" data-testid="access-denied">
        <p class="font-semibold">許可されていません</p>
        <p class="text-cork-muted mt-1">このアカウントではこの web を使えない。管理者に確認してほしい。</p>
      </div>
      <p v-else-if="!loaded" class="text-cork-muted p-4 text-sm" data-testid="list-loading">読み込み中…</p>
      <div v-else-if="noTarget" class="p-4 text-sm" data-testid="no-target">
        <p class="font-semibold">接続先が無い</p>
        <p class="text-cork-muted mt-1">この web が指す center が設定されていない。</p>
      </div>
      <div v-else-if="!centerList.reachable && !notWhole" class="p-4 text-sm" data-testid="center-unreachable">
        <p class="font-semibold">center に問い合わせられなかった</p>
        <p v-if="reason" class="text-cork-muted mt-1 break-words">{{ reason }}</p>
      </div>
      <template v-if="!denied && loaded && !noTarget">
        <div
          v-if="sessionCount"
          class="border-cork-border flex flex-wrap items-center gap-1 border-b px-2 py-1.5 text-xs"
          data-testid="session-activity-summary"
        >
          <button
            v-for="c in ACTIVITY_CHIPS.filter((x) => !x.hideZero || activityCounts[x.key] > 0)"
            :key="c.key"
            type="button"
            class="hover:bg-cork-elevated flex min-h-9 items-center gap-1 rounded px-2 py-1"
            :class="[
              activityFilter === c.key ? 'bg-cork-elevated ring-1 ring-current' : '',
              c.key === 'needs-input' && activityCounts[c.key] > 0 ? 'text-warning font-semibold' : (c.cls ?? 'text-cork-muted'),
            ]"
            :aria-pressed="activityFilter === c.key"
            :aria-label="`${c.label} ${activityCounts[c.key]}`"
            :data-testid="`session-activity-summary-${c.key}`"
            :data-count="activityCounts[c.key]"
            @click="toggleFilter(c.key)"
          >
            <UIcon :name="c.icon" class="size-4" aria-hidden="true" />
            {{ activityCounts[c.key] }}
          </button>
        </div>
        <ul class="phone-session-rows flex flex-col" aria-label="セッション一覧">
          <li
            v-for="g in sideRows"
            :key="g.name"
            class="border-cork-border flex min-h-18 items-center gap-3 border-b text-lg"
            data-testid="side-row"
            :data-name="g.name"
          >
            <NuxtLink :to="`/s/${encodeURIComponent(g.name)}`" class="flex min-h-18 min-w-0 flex-1 items-center gap-3 py-3" :class="g.unusable ? 'flex-col items-stretch justify-center gap-y-1.5 px-4' : 'pr-4 pl-4'" data-testid="side-link">
            <div :class="g.unusable ? 'flex w-full min-w-0 items-center gap-2' : 'contents'" data-testid="side-row-line">
            <UIcon name="i-lucide-terminal-square" class="size-6 shrink-0" :style="{ color: sessionIconColor(g) }" :title="g.agentTip" role="img" :aria-label="sessionIconLabel({ agentId: g.agentId, agent: g.agent, agentName: g.modelMark.agentName }, g.agentTip)" data-testid="side-agent-icon" :data-agent-color="sessionIconColor(g)" />
            <span class="truncate" data-testid="side-row-name">{{ g.name }}</span>
            <UIcon
              v-if="g.instructions"
              name="i-lucide-scroll-text"
              class="text-cork-muted size-5 shrink-0"
              title="追加指示つきで起動した"
              data-testid="session-instructions-mark"
              data-scope="side"
            />
            <UIcon
              v-if="g.auth === 'login_required' || g.auth === 'keychain_locked'"
              name="i-lucide-key-round"
              class="size-6 shrink-0"
              :class="g.auth === 'keychain_locked' ? 'text-cork-danger-text' : 'text-warning'"
              :title="g.auth === 'keychain_locked' ? 'keychain ロック中' : '要再ログイン'"
              data-testid="side-auth"
              :data-auth="g.auth"
            />
            <SessionMigrationMark :name="g.name" large />
            <SessionProgressMark v-if="g.progress" :progress="g.progress" :background-known="g.backgroundKnown" class="ml-auto" />
            <SessionActivityMark v-if="g.activity" :activity="g.activity" :waiting-reply="g.remoteWaiting" :issues="g.remoteIssues" :class="g.progress ? '' : 'ml-auto'" />
            <!-- As on the desktop's row: a sleeping session shows "スリープ" where its context left would be. -->
            <UBadge
              v-if="g.sleeping"
              color="neutral"
              variant="subtle"
              size="lg"
              label="スリープ"
              class="shrink-0 whitespace-nowrap"
              :class="g.activity || g.progress ? '' : 'ml-auto'"
              data-testid="side-sleeping"
            />
            <ContextUsage v-else :usage="g.contextUsage" percent-only :class="g.activity || g.progress ? '' : 'ml-auto'" data-scope="side" />
            </div>
            <span v-if="g.unusable" class="flex min-w-0 flex-nowrap items-center gap-x-2 overflow-hidden" data-testid="side-row-badges">
              <UBadge v-if="g.unusable" color="warning" variant="subtle" size="lg" label="使えない" class="shrink-0 whitespace-nowrap" :title="g.unusable" :aria-label="`使えない: ${g.unusable}`" data-testid="side-unusable" />
            </span>
            </NuxtLink>
          </li>
        </ul>
        <p v-if="centerList.reachable && !notWhole && !sessionCount" class="text-cork-muted p-4 text-sm" data-testid="no-sessions">session が無い</p>
      </template>
    </main>
  </div>
</template>

<style scoped>
/* Phone list only: the shared marks (also on the desktop / PC rows) are drawn larger here, in step with the bigger row.
   UIcon draws a CSS icon (a span, no svg), so the mark's direct child is sized. */
.phone-session-rows :deep([data-testid="session-activity"] > *),
.phone-session-rows :deep([data-testid="session-progress"] > *) {
  width: 1.25rem;
  height: 1.25rem;
}
.phone-session-rows :deep([data-testid="context-usage"]) {
  font-size: 0.875rem;
}
</style>
