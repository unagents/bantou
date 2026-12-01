<script setup lang="ts">
import { byRecent } from "../api/approval-util";
import type { Approval } from "../types/approval";

// The approval screen: questions the caps put to the user (waiting, then the history). It reads the center's ledger; the
// center is the one that decides what a press is worth. A client that cannot resolve (web, an `mcp` key) only reads.
const open = defineModel<boolean>("open", { required: true });

const { approvals, loadError, readOnlyReason, reload, choose, reject, revoke } = useApprovals();

// Entries that were waiting when this dialog saw them keep their place in the top list after they are decided, so a press
// turns the buttons into the result right where it was.
const seen = ref<Set<string>>(new Set());
watch(
  approvals,
  (list) => {
    for (const a of list) if (a.status === "asked") seen.value.add(a.id);
  },
  { immediate: true, deep: true },
);

const top = computed(() => approvals.value.filter((a) => seen.value.has(a.id)).sort((a, b) => (a.askedAt < b.askedAt ? -1 : 1)));
const rest = computed(() => approvals.value.filter((a) => !seen.value.has(a.id)).sort(byRecent));
const waitingCount = computed(() => top.value.filter((a) => a.status === "asked").length);

const busyId = ref<string | null>(null);
const errors = ref<Record<string, string>>({});

async function run(a: Approval, call: (a: Approval) => Promise<string | null>) {
  busyId.value = a.id;
  const e = await call(a);
  busyId.value = null;
  const next = { ...errors.value };
  if (e) next[a.id] = e;
  else delete next[a.id];
  errors.value = next;
}

watch(open, (v) => v && void reload(), { immediate: true });
</script>

<template>
  <UModal v-model:open="open" title="承認" description="cap からの問い。ボタンを 1 回押すと確定する" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <div class="flex flex-col gap-4" data-testid="approval-dialog">
        <p v-if="loadError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="approval-load-error">{{ loadError }}</p>
        <p v-if="readOnlyReason" class="text-cork-muted text-xs" data-testid="approval-readonly-banner">{{ readOnlyReason }}</p>

        <section class="flex flex-col gap-2">
          <span class="text-sm font-medium">待ちの問い <span class="text-cork-muted" data-testid="approval-waiting-count">{{ waitingCount }}</span></span>
          <p v-if="!top.length" class="text-cork-muted text-xs" data-testid="approval-none">待ちの問いは無い</p>
          <ul class="flex flex-col gap-2" data-testid="approval-pending">
            <template v-for="a in top" :key="a.id">
              <ApprovalItem
                :approval="a"
                :read-only-reason="readOnlyReason"
                :busy="busyId === a.id"
                @choose="run(a, (x) => choose(x, $event))"
                @reject="run(a, reject)"
                @revoke="run(a, revoke)"
              />
              <p v-if="errors[a.id]" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="approval-error">{{ errors[a.id] }}</p>
            </template>
          </ul>
        </section>

        <section class="flex flex-col gap-2">
          <span class="text-sm font-medium">履歴</span>
          <p v-if="!rest.length" class="text-cork-muted text-xs" data-testid="approval-history-none">履歴は無い</p>
          <ul class="flex flex-col gap-2" data-testid="approval-history">
            <template v-for="a in rest" :key="a.id">
              <ApprovalItem
                :approval="a"
                :read-only-reason="readOnlyReason"
                :busy="busyId === a.id"
                @choose="run(a, (x) => choose(x, $event))"
                @reject="run(a, reject)"
                @revoke="run(a, revoke)"
              />
              <p v-if="errors[a.id]" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="approval-error">{{ errors[a.id] }}</p>
            </template>
          </ul>
        </section>
      </div>
    </template>
  </UModal>
</template>
