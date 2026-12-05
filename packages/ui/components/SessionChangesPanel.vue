<script setup lang="ts">
import type { SessionChangesState } from "../composables/useSessionChanges";

defineProps<{ session?: string; state: SessionChangesState }>();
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
          <li
            v-for="(change, index) in state.changes"
            :key="index"
            class="border-cork-border flex min-w-0 flex-col rounded-md border px-3 py-1.5"
            data-testid="changes-item"
          >
            <span v-if="change.title" class="truncate text-sm" data-testid="changes-item-title" :title="change.title">{{ change.title }}</span>
            <span
              class="truncate"
              :class="change.title ? 'text-cork-muted text-xs' : 'text-sm'"
              data-testid="changes-item-name"
              :title="change.name"
            >{{ change.name }}</span>
          </li>
        </ul>
      </template>
    </div>
  </aside>
</template>
