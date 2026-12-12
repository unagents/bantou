<script setup lang="ts">
// PC width (1024px and up): the desktop's main screen (shared MainBoard + AppHeader) with the controls the web does not
// have turned off (center update, the app's own update, "接続", the window padding). The web's own "server・cap" cards
// open from the header, beside the shared controls.
defineProps<{ select?: string | null }>();
// A row picked at PC width moves the URL to that session (replace: no history entry per click), so a narrower window
// shows that session's page.
function opened(name: string) {
  void navigateTo(`/s/${encodeURIComponent(name)}`, { replace: true });
}
const serverOpen = ref(false);
</script>

<template>
  <MainBoard :select="select" @open="opened">
    <template #header="h">
      <div class="relative">
        <AppHeader
          :approval-count="h.approvalCount"
          :approval-attention="h.approvalAttention"
          :add-session-disabled-reason="h.addSessionDisabledReason"
          :updater="null"
          :show-center-update="false"
          :show-connect="false"
          :window-controls="false"
          @add-session="h.openAddSession"
          @center="h.openCenter"
          @approvals="h.openApprovals"
        />
        <UButton
          class="absolute top-1/2 left-28 z-20 -translate-y-1/2"
          size="sm"
          variant="ghost"
          icon="i-lucide-server"
          label="server・cap"
          data-testid="tab-server"
          @click="serverOpen = true"
        />
      </div>
      <UModal v-model:open="serverOpen" title="server・cap" :ui="{ content: 'max-w-3xl' }">
        <template #body>
          <div data-testid="server-cap-page"><ServerCapCards /></div>
        </template>
      </UModal>
    </template>
  </MainBoard>
</template>
