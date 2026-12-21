<script setup lang="ts">
import { CENTER_RUNNING_EVENT, centerConnection, centerReportDesktopUpdated, centerUpdateGet, OS_NETWORK_EVENT } from "#bantou-ui/api";
import { createOncePerRun, reportDesktopUpdatedOrThrow } from "#bantou-ui/api/desktop-updated-util";
import { getVersion } from "@tauri-apps/api/app";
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

// Menu "center を更新..." (emitted to the focused window only): the same as the header's "center を更新" (状態, and a check).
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

// The header's "center を更新" names the host when the center is on another host (remote / server by IP). The name is the
// one the center answers (the same as the update section shows); until it is known, the hostname of the url it is reached by.
// A center on this Mac reached by loopback is this Mac's own: no host.
const centerUpdateHost = ref<string | null>(null);
const centerUpdateUrlHost = ref<string | null>(null);
let hostRead = 0;
async function readCenterHost() {
  const seq = ++hostRead;
  try {
    const c = await centerConnection();
    const urlHost = c.source && c.source !== "sidecar" && c.url ? hostOf(c.url) : null;
    const remote = urlHost && !isLoopback(urlHost) ? urlHost : null;
    if (seq !== hostRead) return;
    // Another center than the one read last time: the name the old one answered goes; the url's hostname until the new
    // one answers. The own center (sidecar / loopback): no host.
    const changed = centerUpdateUrlHost.value !== remote;
    centerUpdateUrlHost.value = remote;
    if (!remote) return void (centerUpdateHost.value = null);
    if (changed || centerUpdateHost.value === null) centerUpdateHost.value = remote;
    if (!c.connected) return;
    try {
      const answered = (await centerUpdateGet()).host || remote;
      if (seq === hostRead) centerUpdateHost.value = answered;
    } catch {
      if (seq === hostRead) centerUpdateHost.value = remote; // an older center: the url's hostname
    }
  } catch {
    if (seq === hostRead) centerUpdateHost.value = centerUpdateUrlHost.value = null;
  }
}
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "") || null;
  } catch {
    return null;
  }
}
function isLoopback(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}
onMounted(() => void readCenterHost());
// Read again when the connection to the center changes: it comes up or goes (the reason "セッション追加" is off changes,
// or a dialog that can change it closed: MainBoard's `centerMayChange`), the own center was started, or the network changed.
const offHostEvents: Array<() => void> = [];
let hostEventsGone = false;
onMounted(async () => {
  for (const ev of [CENTER_RUNNING_EVENT, OS_NETWORK_EVENT]) {
    try {
      const off = await getTransport().listen(ev, () => void readCenterHost());
      if (hostEventsGone) off();
      else offHostEvents.push(off);
    } catch {
      // no event (a test transport): the other triggers still read it
    }
  }
});
// After an app update (the saved version differs): tell the center once it is connected (CENTER_RUNNING_EVENT). Failures are ignored.
const LAST_VERSION_KEY = "bantou.desktop.lastVersion";
const triggerUpdateReport = createOncePerRun(async () =>
  reportDesktopUpdatedOrThrow({
    current: await getVersion(),
    previous: localStorage.getItem(LAST_VERSION_KEY),
    report: centerReportDesktopUpdated,
    save: (v) => localStorage.setItem(LAST_VERSION_KEY, v),
  }),
);
onMounted(async () => {
  try {
    const off = await getTransport().listen(CENTER_RUNNING_EVENT, () => void triggerUpdateReport());
    if (hostEventsGone) off();
    else offHostEvents.push(off);
  } catch {
    // no event (a test transport)
  }
  // The event may have come before the listener: when the center is already connected at mount, report now.
  try {
    if ((await centerConnection()).connected) void triggerUpdateReport();
  } catch {
    // not connected yet: the event will come
  }
});
onBeforeUnmount(() => {
  hostEventsGone = true;
  for (const off of offHostEvents.splice(0)) off();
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
  <MainBoard ref="mainBoard" @center-may-change="readCenterHost">
    <template #header="h">
      <AppHeader
        :approval-count="h.approvalCount"
        :approval-attention="h.approvalAttention"
        :network-notice="networkNotice(h.centerError)"
        :add-session-disabled-reason="h.addSessionDisabledReason"
        :updater="updaterState"
        :center-update-host="centerUpdateHost"
        :center-update-url-host="centerUpdateUrlHost"
        @add-session="h.openAddSession"
        @center="h.openCenter"
        @center-update="h.openCenterUpdate"
        @approvals="h.openApprovals"
        @settings="h.openSettings"
        @check-update="checkManually"
        @install-update="installAndRestart"
      />
    </template>
  </MainBoard>
</template>
