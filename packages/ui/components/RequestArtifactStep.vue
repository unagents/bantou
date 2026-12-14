<script setup lang="ts">
// The frame of one document in the artifact steps: its name (with the capability beside it when it has one), the approval
// only when the screen says it is shown, and the operation that opens its preview. It decides nothing itself.
import { approvalText, itemLabel, type ApprovalShown } from "../api/request-detail-util";

const props = defineProps<{ name: string; capability?: string; approval: ApprovalShown }>();
const label = computed(() => itemLabel(props));
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <div class="border-cork-border rounded-lg border p-3" data-testid="artifact-step">
    <div class="flex flex-wrap items-center gap-2">
      <span class="font-mono text-sm" data-testid="artifact-step-name">{{ name }}</span>
      <span v-if="capability" class="text-cork-muted font-mono text-xs" data-testid="artifact-step-capability">{{ capability }}</span>
      <span
        v-if="approval.shown"
        class="border-cork-success-text text-cork-success-text rounded border px-1.5 py-px text-[11px] leading-4"
        data-testid="artifact-step-approval"
      >{{ approvalText(approval.approvedAt) }}</span>
    </div>
    <UButton class="mt-2" size="sm" color="neutral" variant="outline" icon="i-lucide-eye" data-testid="artifact-step-open" @click="emit('open')">{{ label }} の preview を開く</UButton>
  </div>
</template>
