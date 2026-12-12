<script setup lang="ts">
import type { SessionChangesState } from "../composables/useSessionChanges";

// The changes of one session (what the right column used to show), in a dialog opened from the session's bar.
// The close button and Esc close it (UModal).
defineProps<{ owner: string; state: SessionChangesState }>();
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <UModal v-model:open="open" :title="`${owner} の Changes`" description="この session の Changes" data-testid="changes-dialog">
    <template #body>
      <div class="flex max-h-[60vh] min-h-0 flex-col" data-testid="changes-dialog-body">
        <SessionChangesPanel :session="owner" :state="state" class="w-full border-l-0" />
      </div>
    </template>
  </UModal>
</template>
