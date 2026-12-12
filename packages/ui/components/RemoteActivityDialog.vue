<script setup lang="ts">
// The remote work of one session (the same rows the middle column used to show), in a dialog opened from the session's bar.
// The close button and Esc close it (UModal).
defineProps<{ owner: string }>();
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <UModal v-model:open="open" :title="`${owner} の remote`" description="この session の remote の稼働状況" data-testid="remote-dialog">
    <template #body>
      <div class="max-h-[60vh] overflow-y-auto" data-testid="remote-dialog-body">
        <RemoteActivity :key="owner" :owner="owner" />
      </div>
    </template>
  </UModal>
</template>
