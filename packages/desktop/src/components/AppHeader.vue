<script setup lang="ts">
import type { BrokerStatus, UpdaterState } from "#bantou-ui/types";
import { isLocalNetworkDenied, LOCAL_NETWORK_HINT, RELAUNCH_BLOCKED_HINT } from "~/utils/localNetwork";

const props = defineProps<{
  workspacePath: string | null;
  waitingCount: number;
  /** Questions waiting for the user's press (approvals), and entries the cap refused / has not acknowledged. */
  approvalCount: number;
  approvalAttention: number;
  broker: BrokerStatus | null;
  /** The app runs under a responsible process that is gone (`src-tauri/src/launch.rs`): shown with or without a workspace. */
  lanBlocked?: boolean;
  /** Why "セッション追加" is off (no center to talk to). Unset: usable. */
  addSessionDisabledReason?: string | null;
  /** State of the in-app updater; drives the single update control. */
  updater: UpdaterState;
  /** The host of the center the update button is for, when it is not this Mac's own center (another host). */
  centerUpdateHost?: string | null;
  /** The hostname of the url the center is reached by (another host only): shown in the tooltip next to the answered name. */
  centerUpdateUrlHost?: string | null;
}>();
defineEmits<{
  open: [];
  addSession: [];
  center: [];
  centerUpdate: [];
  approvals: [];
  settings: [];
  checkUpdate: [];
  installUpdate: [];
}>();

const idleLabel = computed(() => (props.updater.kind === "checking" ? "確認中…" : props.updater.kind === "latest" ? "最新" : "アップデートを確認"));

const centerUpdateTip = computed(() => {
  const h = props.centerUpdateHost;
  if (!h) return "center の版を確かめて更新する";
  const url = props.centerUpdateUrlHost;
  return `${h}${url && url !== h ? `（${url}）` : ""} の center の版を確かめて更新する`;
});

const brokerErrorText = computed(() => {
  const err = props.broker?.error;
  if (!err) return "broker を探索中…";
  return isLocalNetworkDenied(err) ? `${LOCAL_NETWORK_HINT}\n${err}` : err;
});

/** The messenger tooltip. The relaunch line comes first, connected or not: it is about every LAN connection. */
const brokerText = computed(() => {
  const b = props.broker;
  // Without a workspace there is no broker to report on: only the relaunch line.
  if (!props.workspacePath) return RELAUNCH_BLOCKED_HINT;
  const text = b?.connected ? `${b.name} @ ${b.broker_url}` : brokerErrorText.value;
  return props.lanBlocked ? `${RELAUNCH_BLOCKED_HINT}\n${text}` : text;
});

function fmt(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function progressText(downloaded: number, total: number | null): string {
  if (total === null || total <= 0) return fmt(downloaded);
  const pct = Math.floor(Math.min(100, (downloaded / total) * 100));
  return `${fmt(downloaded)} / ${fmt(total)} · ${pct}%`;
}
</script>

<template>
  <header
    data-tauri-drag-region="deep"
    class="border-cork-border bg-cork-surface sticky top-0 z-10 flex h-(--cork-header-height) items-center gap-3 border-b pr-4 pl-20"
  >
    <h1 class="font-display text-lg font-semibold">bantou</h1>
    <span v-if="workspacePath" class="text-cork-muted min-w-0 truncate text-xs">{{ workspacePath }}</span>
    <div class="ml-auto flex min-w-0 shrink items-center gap-1 lg:gap-3">
      <UBadge
        v-if="waitingCount > 0"
        color="warning"
        variant="subtle"
        icon="i-lucide-message-circle-question"
        :label="`返答待ち ${waitingCount}`"
      />
      <UTooltip
        v-if="workspacePath || lanBlocked"
        :text="brokerText"
      >
        <span class="flex items-center gap-1 text-xs" data-testid="messenger-status">
          <span
            class="size-2 rounded-full"
            :class="broker?.connected && !lanBlocked ? 'bg-green-400' : 'bg-amber-400'"
          />
          <span class="text-cork-muted hidden lg:inline">messenger</span>
        </span>
      </UTooltip>
      <UTooltip :text="addSessionDisabledReason ?? 'center のセッションを追加'">
        <span>
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            icon="i-lucide-user-plus"
            aria-label="セッション追加"
            :disabled="!!addSessionDisabledReason"
            data-testid="open-add-session"
            @click="$emit('addSession')"
          >
            <!-- A narrow window keeps the icon (the tooltip names it) so the header fits. -->
            <span class="hidden lg:inline">セッション追加</span>
          </UButton>
        </span>
      </UTooltip>
      <span v-if="addSessionDisabledReason" class="text-cork-muted max-w-48 truncate text-xs" data-testid="add-disabled-reason">{{ addSessionDisabledReason }}</span>
      <UTooltip :text="updater.kind === 'error' ? updater.message : ''" :disabled="updater.kind !== 'error'">
        <span>
          <UButton
            v-if="updater.kind === 'available'"
            size="sm"
            variant="soft"
            color="primary"
            icon="i-lucide-download"
            :label="`アップデートして再起動（v${updater.version}）`"
            data-testid="updater-control"
            data-updater-state="available"
            @click="$emit('installUpdate')"
          />
          <UButton
            v-else-if="updater.kind === 'downloading'"
            size="sm"
            variant="soft"
            color="primary"
            icon="i-lucide-loader-circle"
            :label="`ダウンロード中 ${progressText(updater.downloaded, updater.contentLength)}`"
            disabled
            data-testid="updater-control"
            data-updater-state="downloading"
          />
          <UButton
            v-else-if="updater.kind === 'installing'"
            size="sm"
            variant="soft"
            color="primary"
            icon="i-lucide-loader-circle"
            label="再起動します…"
            disabled
            data-testid="updater-control"
            data-updater-state="installing"
          />
          <UButton
            v-else-if="updater.kind === 'error'"
            size="sm"
            variant="ghost"
            color="error"
            icon="i-lucide-circle-alert"
            :label="`${updater.version ? 'アップデートに失敗' : '確認に失敗'}: ${updater.message}`"
            class="max-w-72"
            data-testid="updater-control"
            data-updater-state="error"
            @click="$emit('checkUpdate')"
          />
          <UButton
            v-else
            size="sm"
            variant="ghost"
            color="neutral"
            :icon="updater.kind === 'checking' ? 'i-lucide-loader-circle' : 'i-lucide-refresh-cw'"
            :aria-label="idleLabel"
            :title="idleLabel"
            :disabled="updater.kind !== 'idle'"
            data-testid="updater-control"
            :data-updater-state="updater.kind"
            @click="$emit('checkUpdate')"
          >
            <span class="hidden lg:inline">{{ idleLabel }}</span>
          </UButton>
        </span>
      </UTooltip>
      <UTooltip :text="centerUpdateTip">
        <!-- The words stay at every width (an icon alone was not found); only the host is cut short. -->
        <UButton
          size="sm"
          variant="ghost"
          color="neutral"
          icon="i-lucide-server-cog"
          class="max-w-64 min-w-36 shrink"
          data-testid="open-center-update"
          :data-host="centerUpdateHost ?? ''"
          @click="$emit('centerUpdate')"
        >
          <span class="flex min-w-0 items-center whitespace-nowrap"><span class="shrink-0" data-testid="open-center-update-label">center を更新</span><span v-if="centerUpdateHost" class="flex min-w-0">（<span class="min-w-10 truncate" data-testid="open-center-update-host">{{ centerUpdateHost }}</span>）</span></span>
        </UButton>
      </UTooltip>
      <UButton
        size="sm"
        :variant="approvalCount > 0 ? 'soft' : 'ghost'"
        :color="approvalCount > 0 ? 'warning' : 'neutral'"
        icon="i-lucide-shield-check"
        :label="approvalCount > 0 ? `承認待ち ${approvalCount}` : '承認'"
        :aria-label="`承認（待ち ${approvalCount}）`"
        data-testid="open-approvals"
        :data-count="approvalCount"
        @click="$emit('approvals')"
      >
        <template v-if="approvalAttention > 0" #trailing>
          <UBadge color="error" variant="subtle" size="sm" :label="`要確認 ${approvalAttention}`" data-testid="approvals-attention" />
        </template>
      </UButton>
      <UButton size="sm" variant="ghost" color="neutral" icon="i-lucide-folder-open" @click="$emit('open')" />
      <UButton
        size="sm"
        variant="ghost"
        color="neutral"
        icon="i-lucide-server"
        aria-label="center"
        data-testid="open-center"
        @click="$emit('center')"
      />
      <UButton
        size="sm"
        variant="ghost"
        color="neutral"
        icon="i-lucide-settings"
        aria-label="設定"
        data-testid="open-settings"
        @click="$emit('settings')"
      />
    </div>
  </header>
</template>
