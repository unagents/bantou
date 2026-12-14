<script setup lang="ts">
import { SESSION_CHANGES_REFRESH, type SessionChangesState } from "../composables/useSessionChanges";

import { CENTER_DETAIL_UNSUPPORTED } from "../api/session-changes-util";
import { STATUS_CLASS as statusClass } from "../api/status-class";

const props = defineProps<{
  session?: string;
  state: SessionChangesState;
  /** The detail opens over the whole screen (a phone). */
  fullscreen?: boolean;
}>();

// A row opens the detail of its request over the list; closing it leaves the list as it was. A row of a center that does not
// return the request id cannot be opened: it says so instead.
const openId = ref<string | null>(null);
const unsupported = ref(false);
watch(() => props.session, () => { openId.value = null; unsupported.value = false; });

function openRow(requirementId: string | undefined) {
  if (requirementId === undefined || requirementId === "") {
    unsupported.value = true;
    return;
  }
  unsupported.value = false;
  openId.value = requirementId;
}

// After a deletion the list is read again at once (`useSessionChanges` provides it); the panel never removes a row itself.
const refreshNow = inject<(() => void) | undefined>(SESSION_CHANGES_REFRESH, undefined);
function removed() {
  openId.value = null;
  refreshNow?.();
}
</script>

<template>
  <aside
    aria-label="Changes"
    class="border-cork-border flex min-h-0 shrink-0 flex-col border-l"
    data-testid="changes-panel"
  >
    <header class="border-cork-border border-b px-3 py-2.5">
      <h2 class="text-sm font-semibold">Changes</h2>
      <p v-if="session !== undefined" class="text-cork-muted truncate text-xs" :title="session">{{ session }}</p>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
      <p v-if="state.status === 'idle'" class="text-cork-muted px-3 py-2 text-sm">セッションを選択</p>
      <p v-else-if="state.status === 'loading'" data-testid="changes-loading" class="text-cork-muted px-3 py-2 text-sm">
        読み込み中…
      </p>
      <p v-else-if="state.status === 'error'" data-testid="changes-error" class="wrap-anywhere px-3 py-2 text-sm text-error">
        Changes を取得できませんでした
        <span class="mt-1 block text-xs">{{ state.message }}</span>
      </p>
      <template v-else-if="state.status === 'ready'">
        <p v-if="state.changes.length === 0" data-testid="changes-empty" class="text-cork-muted px-3 py-2 text-sm">
          Changes はありません
        </p>
        <ul v-else class="flex flex-col gap-1.5 p-2">
          <li v-for="(change, index) in state.changes" :key="change.requirementId ?? `row-${index}`" data-testid="changes-item">
            <button
              type="button"
              class="border-cork-border hover:bg-cork-elevated flex w-full min-w-0 items-center gap-2 rounded-md border px-3 py-1.5 text-left"
              data-testid="changes-item-open"
              @click="openRow(change.requirementId)"
            >
            <div class="flex min-w-0 flex-1 flex-col">
              <span v-if="change.title" class="truncate text-sm" data-testid="changes-item-title" :title="change.title">{{ change.title }}</span>
              <span
                class="truncate"
                :class="change.title ? 'text-cork-muted text-xs' : 'text-sm'"
                data-testid="changes-item-name"
                :title="change.name"
              >{{ change.name }}</span>
            </div>
            <span
              v-if="change.status && statusClass[change.status]"
              class="w-12 shrink-0 rounded border py-px text-center text-[10px] leading-4"
              :class="statusClass[change.status]"
              data-testid="changes-item-status"
              :data-status="change.status"
            >{{ change.status }}</span>
            </button>
          </li>
        </ul>
        <p v-if="unsupported" class="text-cork-warning-text px-3 pb-2 text-xs" data-testid="changes-detail-unsupported">{{ CENTER_DETAIL_UNSUPPORTED }}</p>
      </template>
    </div>
    <RequestDetailDialog
      v-if="openId !== null && session !== undefined"
      :key="openId"
      :session="session"
      :request-id="openId"
      :fullscreen="fullscreen"
      @close="openId = null"
      @removed="removed"
      @settled="refreshNow?.()"
    />
  </aside>
</template>
