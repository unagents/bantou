<script setup lang="ts">
import type { SessionChangesState } from "../composables/useSessionChanges";

import type { ChangeStatus } from "../api/session-changes-util";

defineProps<{
  session?: string;
  state: SessionChangesState;
  /** Inside a dialog (the session bar's "Changes"): the dialog's title names it, so no heading and no left border, and the panel
   *  fills the dialog's height so its own list scrolls (the dialog's title stays put). */
  embedded?: boolean;
}>();

/** Badge colours from the cork palette: todo stays quiet, plan / doing / done each have their own colour. */
const statusClass: Record<ChangeStatus, string> = {
  todo: "border-cork-border text-cork-muted",
  plan: "border-cork-accent text-cork-accent-hover",
  doing: "border-cork-warning-text text-cork-warning-text",
  done: "border-cork-success-text text-cork-success-text",
};
</script>

<template>
  <aside
    aria-label="Changes"
    class="flex min-h-0 flex-col"
    :class="embedded ? 'flex-1' : 'border-cork-border shrink-0 border-l'"
    data-testid="changes-panel"
  >
    <header v-if="!embedded" class="border-cork-border border-b px-3 py-2.5">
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
          <li
            v-for="(change, index) in state.changes"
            :key="index"
            class="border-cork-border flex min-w-0 items-center gap-2 rounded-md border px-3 py-1.5"
            data-testid="changes-item"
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
          </li>
        </ul>
      </template>
    </div>
  </aside>
</template>
