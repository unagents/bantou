<script setup lang="ts">
import { clientText, canRevoke, declineReasonText, isGone, isUnacked, STATUS_LABEL, targetLines, timeText } from "../api/approval-util";
import type { Approval } from "../types/approval";

// One entry of the ledger. Waiting (`asked`) with a client that can resolve: one button per option and a reject button; one
// press decides (no confirmation, no input). Anything else: the result, as the center's ledger has it. The question, the options and
// the target are shown as the center sends them.
const props = withDefaults(defineProps<{
  approval: Approval;
  /** Why the buttons are not shown (the client cannot resolve); null: they are. */
  readOnlyReason: string | null;
  busy: boolean;
  /** Kept in view (refused by the cap, or approved with no ack); computed by the list, which knows the other entries. */
  attention: boolean;
  /** Whether a revoke button may be shown here. Not in the waiting list: a row that was just decided stays in place there, and a press must not land on it by mistake (revoke is in the history). */
  revocable?: boolean;
}>(), { revocable: true });
const emit = defineEmits<{
  choose: [option: string];
  reject: [];
  revoke: [];
}>();

const a = computed(() => props.approval);
const waiting = computed(() => a.value.status === "asked" && !isGone(a.value));
const gone = computed(() => isGone(a.value));
const lines = computed(() => targetLines(a.value.target));
const statusColor = computed(() => {
  const s = a.value.status;
  if (gone.value) return "neutral";
  return s === "declined" ? "error" : s === "asked" || isUnacked(a.value) ? "warning" : s === "acted" ? "success" : "neutral";
});
</script>

<template>
  <li
    class="border-cork-border flex flex-col gap-2 border p-3 text-sm"
    :class="attention && !gone ? 'border-warning bg-warning/5' : ''"
    data-testid="approval-item"
    :data-id="a.id"
    :data-status="a.status"
  >
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <UBadge color="neutral" variant="subtle" :label="a.session" data-testid="approval-session" />
      <UBadge :color="statusColor" variant="subtle" :label="STATUS_LABEL[a.status]" data-testid="approval-status" />
      <span class="text-cork-muted">{{ timeText(a.askedAt) }}</span>
    </div>

    <p class="font-medium whitespace-pre-wrap" data-testid="approval-question">{{ a.question }}</p>

    <dl class="text-cork-muted grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs" data-testid="approval-target">
      <dt>操作</dt>
      <dd class="text-default" data-testid="approval-operation">{{ a.operation }}</dd>
      <template v-for="l in lines" :key="l.key">
        <dt>{{ l.key || "対象" }}</dt>
        <dd class="text-default break-all">{{ l.value }}</dd>
      </template>
    </dl>

    <!-- waiting: one press decides -->
    <template v-if="waiting">
      <div v-if="!readOnlyReason" class="flex flex-wrap gap-2" data-testid="approval-buttons">
        <UButton
          v-for="o in a.options"
          :key="o"
          size="sm"
          color="primary"
          :label="o"
          :disabled="busy"
          data-testid="approval-option"
          :data-option="o"
          @click="emit('choose', o)"
        />
        <UButton size="sm" color="neutral" variant="outline" label="却下" :disabled="busy" data-testid="approval-reject" @click="emit('reject')" />
      </div>
      <template v-else>
        <ul class="text-xs" data-testid="approval-options-readonly">
          <li v-for="o in a.options" :key="o" class="before:content-['・']">{{ o }}</li>
        </ul>
        <p class="text-cork-muted text-xs" data-testid="approval-readonly">{{ readOnlyReason }}</p>
      </template>
    </template>

    <!-- decided: the result -->
    <div v-else class="flex flex-col gap-0.5 text-xs" data-testid="approval-result">
      <p v-if="a.status !== 'withdrawn' && a.status !== 'asked'">
        <template v-if="a.status === 'rejected'">却下</template>
        <template v-else>選択: <span class="font-medium" data-testid="approval-chosen">{{ a.option }}</span></template>
        <span class="text-cork-muted">
          （{{ timeText(a.resolvedAt) }}<template v-if="a.resolvedBy"> ・ {{ clientText(a.resolvedBy) }}</template>）
        </span>
      </p>
      <p v-else-if="a.status === 'withdrawn'" class="text-cork-muted" data-testid="approval-withdrawn">cap が取り下げた（{{ timeText(a.withdrawnAt) }}）</p>
      <p v-if="a.status === 'acted'" data-testid="approval-ack">cap が着手した（{{ timeText(a.ackedAt) }}）</p>
      <p v-if="gone" class="text-cork-muted" data-testid="approval-session-gone">session は削除済み（{{ timeText(a.sessionGoneAt) }}）</p>
      <p v-if="a.status === 'declined'" class="text-cork-danger-text" data-testid="approval-ack">
        cap が拒んだ（{{ timeText(a.ackedAt) }}）<template v-if="a.declineReason"> 理由: {{ declineReasonText(a.declineReason) }}</template>
      </p>
      <p v-if="isUnacked(a)" class="text-warning" data-testid="approval-unacked">cap からの ack が無い（着手も拒否も返っていない）</p>
      <p v-if="a.status === 'revoked'" data-testid="approval-revoked">
        取り消した（{{ timeText(a.revokedAt) }}<template v-if="a.revokedBy"> ・ {{ clientText(a.revokedBy) }}</template>）
      </p>
      <div v-if="revocable && canRevoke(a) && !readOnlyReason" class="mt-1">
        <UButton size="xs" color="neutral" variant="outline" label="取り消す" :disabled="busy" data-testid="approval-revoke" @click="emit('revoke')" />
      </div>
    </div>
  </li>
</template>
