<script setup lang="ts">
import type { UpdaterState } from "#bantou-ui/types";

// The shared header. The controls web does not show (center update, the app's own update, "接続", the LAN notice) are
// turned off by props; the defaults are the desktop's header.
const props = withDefaults(defineProps<{
  /** Questions waiting for the user's press (approvals), and entries the cap refused / has not acknowledged. */
  approvalCount: number;
  approvalAttention: number;
  /** The LAN notice lines (the caller decides when the LAN is wrong). Empty / unset: no mark at all. */
  networkNotice?: string | null;
  /** Why "セッション追加" is off (no center to talk to). Unset: usable. */
  addSessionDisabledReason?: string | null;
  /** State of the in-app updater; drives the single update control. Unset: no app-update control. */
  updater?: UpdaterState | null;
  /** The host of the center the update button is for, when it is not this Mac's own center (another host). */
  centerUpdateHost?: string | null;
  /** The hostname of the url the center is reached by (another host only): shown in the tooltip next to the answered name. */
  centerUpdateUrlHost?: string | null;
  /** Show "center を更新" (default: shown). */
  showCenterUpdate?: boolean;
  /** Show "接続" (default: shown). */
  showConnect?: boolean;
  /** Show the drag-region padding for the window controls (default: on). */
  windowControls?: boolean;
}>(), { showCenterUpdate: true, showConnect: true, windowControls: true, updater: null, networkNotice: null });
defineEmits<{
  addSession: [];
  center: [];
  centerUpdate: [];
  approvals: [];
  settings: [];
  checkUpdate: [];
  installUpdate: [];
}>();

const idleLabel = computed(() => (props.updater?.kind === "checking" ? "確認中…" : props.updater?.kind === "latest" ? "最新" : "アップデートを確認"));

const centerUpdateTip = computed(() => {
  const h = props.centerUpdateHost;
  if (!h) return "center の版を確かめて更新する";
  const url = props.centerUpdateUrlHost;
  return `${h}${url && url !== h ? `（${url}）` : ""} の center の版を確かめて更新する`;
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
    :data-tauri-drag-region="windowControls ? 'deep' : undefined"
    class="border-cork-border bg-cork-surface sticky top-0 z-10 flex min-h-(--cork-header-height) shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 pr-4"
    :class="windowControls ? 'pl-20' : 'pl-4'"
  >
    <h1 class="font-display text-lg font-semibold">bantou</h1>
    <!-- A narrow window wraps the header onto a second line (the words stay; an icon alone was not found). -->
    <div class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <UTooltip v-if="networkNotice" :text="networkNotice">
        <span class="flex items-center gap-1 text-xs" data-testid="network-notice">
          <UIcon name="i-lucide-triangle-alert" class="size-4 text-amber-400" :aria-label="networkNotice" />
        </span>
      </UTooltip>
      <UTooltip :text="addSessionDisabledReason ?? 'center のセッションを追加'">
        <span>
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            icon="i-lucide-user-plus"
            label="セッション追加"
            :disabled="!!addSessionDisabledReason"
            data-testid="open-add-session"
            @click="$emit('addSession')"
          />
        </span>
      </UTooltip>
      <span v-if="addSessionDisabledReason" class="text-cork-muted max-w-80 text-xs break-words whitespace-normal" data-testid="add-disabled-reason">{{ addSessionDisabledReason }}</span>
      <UTooltip v-if="updater" :text="updater.kind === 'error' ? updater.message : ''" :disabled="updater.kind !== 'error'">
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
            :label="idleLabel"
            :disabled="updater.kind !== 'idle'"
            data-testid="updater-control"
            :data-updater-state="updater.kind"
            @click="$emit('checkUpdate')"
          />
        </span>
      </UTooltip>
      <UTooltip v-if="showCenterUpdate" :text="centerUpdateTip">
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
      <UButton
        v-if="showConnect"
        size="sm"
        variant="ghost"
        color="neutral"
        icon="i-lucide-plug"
        label="接続"
        data-testid="open-settings"
        @click="$emit('settings')"
      />
      <UButton
        size="sm"
        variant="ghost"
        color="neutral"
        icon="i-lucide-server"
        label="center"
        data-testid="open-center"
        @click="$emit('center')"
      />
    </div>
  </header>
</template>
