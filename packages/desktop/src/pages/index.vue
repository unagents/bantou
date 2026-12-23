<script setup lang="ts">
import { OPEN_CENTER_UPDATE_EVENT } from "#bantou-ui/api/updater";
import { getPlatform, getTransport } from "~/tauri";
import { isLocalNetworkDenied, LOCAL_NETWORK_HINT, RELAUNCH_BLOCKED_HINT } from "~/utils/localNetwork";

const mainBoard = ref<{ openCenter: () => void; openCenterUpdate: () => void } | null>(null);
const { state: updaterState, checkManually, installAndRestart } = useUpdater();

// How this app was launched does not change while it runs: asked once.
const lanBlocked = ref(false);
onMounted(async () => {
  try {
    lanBlocked.value = (await getTransport().invoke<boolean | null>("launch_lan_blocked")) === true;
  } catch {
    lanBlocked.value = false;
  }
});

// Menu "center を更新..." (emitted to the focused window only): opens the center view at 状態 and looks for a newer version once.
// The header's "center" opens the same view without a check.
let offCenterUpdate: (() => void) | null = null;
let centerUpdateGone = false;
onMounted(async () => {
  const off = await getPlatform().currentWindow().listen(OPEN_CENTER_UPDATE_EVENT, () => mainBoard.value?.openCenterUpdate());
  if (centerUpdateGone) off();
  else offCenterUpdate = off;
});
onBeforeUnmount(() => {
  centerUpdateGone = true;
  offCenterUpdate?.();
});

/** The LAN notice lines shown only when something is wrong with the LAN (none: no mark at all). */
function networkNotice(centerError: string | null): string {
  const lines: string[] = [];
  if (lanBlocked.value) lines.push(RELAUNCH_BLOCKED_HINT);
  if (isLocalNetworkDenied(centerError)) lines.push(LOCAL_NETWORK_HINT);
  return lines.join("\n");
}
</script>

<template>
  <MainBoard ref="mainBoard">
    <template #header="h">
      <AppHeader
        :approval-count="h.approvalCount"
        :approval-attention="h.approvalAttention"
        :network-notice="networkNotice(h.centerError)"
        :add-session-disabled-reason="h.addSessionDisabledReason"
        :updater="updaterState"
        @add-session="h.openAddSession"
        @center="h.openCenter"
        @approvals="h.openApprovals"
        @settings="h.openSettings"
        @check-update="checkManually"
        @install-update="installAndRestart"
      />
    </template>
  </MainBoard>
</template>
