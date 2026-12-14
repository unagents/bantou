<script setup lang="ts">
// The card of one document in the artifact area (its capability beside the name when it has one): the whole card is one
// button that opens its preview. The approval is shown only when the screen says so, in the same words as the frame.
import { approvalText, itemLabel, type ApprovalShown } from "../api/request-detail-util";

const props = defineProps<{ name: string; capability?: string; approval: ApprovalShown }>();
const label = computed(() => itemLabel(props));
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <button
    type="button"
    class="border-cork-border hover:bg-cork-elevated flex w-48 shrink-0 flex-col items-start gap-2 rounded-lg border p-3 text-left"
    :aria-label="`${label} の preview を開く`"
    data-testid="artifact-card"
    @click="emit('open')"
  >
    <span class="flex items-center gap-1 font-mono text-sm"><UIcon name="i-lucide-file-text" />{{ name }}</span>
    <span v-if="capability" class="text-cork-muted font-mono text-xs" data-testid="artifact-card-capability">{{ capability }}</span>
    <span
      v-if="approval.shown"
      class="border-cork-success-text text-cork-success-text rounded border px-1.5 py-px text-[11px] leading-4"
      data-testid="artifact-card-approval"
    >{{ approvalText(approval.approvedAt) }}</span>
    <span class="text-cork-muted text-xs">押すと中身を開きます</span>
  </button>
</template>
