<script setup lang="ts">
import { useResizeObserver } from "@vueuse/core";
import type { ComponentPublicInstance } from "vue";
import { getPlatform } from "~/tauri";
import {
  agentLoginCancel,
  fetchAgents,
  centerCommonSettingsGet,
  centerConnection,
  centerCommonSettingsUpdate,
  centerConnectSnippets,
  centerIpStatus,
  centerLocalIps,
  centerGetSettings,
  centerRegenerateToken,
  centerSetSettings,
  centerStatus,
} from "../api";
import { commonNotes } from "../composables/agentView";
import { isRemoteOnly } from "../composables/centerRole";
import { draftError, draftOf, emptyDraft, serversText, toCenterUpdate, type SettingsDraft } from "../composables/sessionInstructions";
import { cloneGuardrailDraft, guardrailDraftError, guardrailDraftOf, guardrailUpdate, type GuardrailRow } from "../composables/guardrailSchemas";
import { workerArgsOf, workerArgsUpdate } from "../composables/workerArgs";
import type { CenterConnectSnippets, CenterConnection, CenterIpStatus, CenterSettings, CenterStatus } from "../types";

const open = defineModel<boolean>("open", { required: true });
const props = withDefaults(
  defineProps<{
    /**
     * connect: the header's "接続" (this PC's center on/off and the server center to connect to).
     * center: the header's "center", in tabs (状態 / この PC の center / 共通の設定 / OpenSpec); one save for the settings tabs.
     */
    view?: "connect" | "center";
    /** center view: look for a newer center once when it opens (the header's "center を更新"; it opens on 状態). */
    checkUpdateOnOpen?: boolean;
    /** center view: bumped by the menu / header "center を更新" while it is open: back to 状態 and look for a newer center again. */
    checkUpdateRequest?: number;
  }>(),
  { view: "connect", checkUpdateOnOpen: false, checkUpdateRequest: 0 },
);
const centerView = computed(() => props.view === "center");
const toast = useToast();
const { renew: renewApprovals } = useApprovals();

// Web mode: the shell cannot run a center of its own (platform.centerSidecar === false). The web opens only the center view
// (no connect view); the start switch, port, IP, status and snippets are not shown and their
// commands are not called. A shell that says nothing (the desktop) is not in this mode.
const webMode = getPlatform().centerSidecar === false;
const connection = ref<CenterConnection | null>(null);
// `force`: the refresh buttons (not the open of the dialog).
async function refreshConnection(force = false) {
  refreshing.value = true;
  try {
    connection.value = await centerConnection(force);
  } catch (e) {
    error.value = String(e);
  } finally {
    refreshing.value = false;
  }
}

const settings = ref<CenterSettings | null>(null);
// Saved state: off with a remote set (see `sidecarVisible`). Set once per open by load().
const remoteOnly = ref(false);
// The settings as loaded (token follows a regenerate, which is stored at once): save is enabled only when the draft differs.
const baseline = ref<string | null>(null);
function snapshot(s: CenterSettings): string {
  return JSON.stringify({ ...s, port: Number(s.port) });
}
const status = ref<CenterStatus | null>(null);
const error = ref<string | null>(null);
const saving = ref(false);
const refreshing = ref(false);

async function refreshStatus() {
  refreshing.value = true;
  try {
    status.value = await centerStatus();
  } catch (e) {
    error.value = String(e);
  } finally {
    refreshing.value = false;
  }
}

async function load() {
  error.value = null;
  try {
    settings.value = await centerGetSettings();
    pendingPort.value = "";
    pendingToken.value = "";
    baseline.value = snapshot(settings.value);
    remoteOnly.value = isRemoteOnly(settings.value);
    if (webMode) {
      // The center-wide settings (共通の設定 / OpenSpec) are the center's, read through GraphQL: the web reads them too.
      await Promise.all([refreshConnection(), centerView.value ? loadCommon() : Promise.resolve()]);
      return;
    }
  } catch (e) {
    error.value = String(e);
  }
  // Web mode never calls the sidecar commands, a failed read included.
  if (webMode) return;
  ipChoice.value = null;
  // The center-wide settings are only shown (and saved) by the center view: the connect view does not read them.
  await Promise.all([refreshStatus(), loadLocalIps(), loadIpStatus(), centerView.value ? loadCommon() : Promise.resolve(), remoteOnly.value && settings.value?.server ? refreshConnection() : Promise.resolve()]);
}

// Center-wide settings (instructions, reference folders): kept by the connected center (own sidecar or a saved
// old-format remote), not in this PC's settings.json, so other desktops see the same values. Read and saved
// through the center's tools, with the same form as a session's project settings.
const common = ref<SettingsDraft>(emptyDraft());
const commonBaseline = ref<SettingsDraft | null>(null);
const commonError = ref<string | null>(null);
// guardrail's schema definitions (center-wide; every place that can edit the center-wide settings shows them).
const guardrail = ref<GuardrailRow[]>([]);
const guardrailBaseline = ref<GuardrailRow[]>([]);
const guardrailDirty = computed(() => JSON.stringify(guardrail.value) !== JSON.stringify(guardrailBaseline.value));
// The openspec-mcp URL (center-wide; empty = none).
const openspecUrl = ref("");
const openspecUrlBaseline = ref("");
// Arguments added to the worker's claude (center-wide; one line as written; empty = none). Applies from the next launch (no server restart).
const workerArgs = ref("");
const workerArgsBaseline = ref("");
const commonDirty = computed(
  () =>
    commonBaseline.value !== null &&
    (guardrailDirty.value || openspecUrl.value !== openspecUrlBaseline.value || workerArgs.value !== workerArgsBaseline.value || JSON.stringify(common.value) !== JSON.stringify(commonBaseline.value)),
);
// Reference folders are editable for every connected center; remote paths are typed, not picked on this PC.
const commonProblem = computed(() => draftError(common.value) ?? guardrailDraftError(guardrail.value));
// A remote draft still belongs to the center it was loaded from, even after clicking the start-sidecar button.
// The agents besides claude: which common settings do not reach their sessions (a short note beside the item).
const agentNotes = ref<ReturnType<typeof commonNotes> | null>(null);
onMounted(async () => {
  if (!centerView.value) return;
  try {
    agentNotes.value = commonNotes(await fetchAgents());
  } catch {
    // the notes only help
  }
});
const commonCanPick = computed(() => !remoteOnly.value && !!settings.value?.enabled);
async function loadCommon() {
  commonError.value = null;
  commonBaseline.value = null;
  try {
    const r = await centerCommonSettingsGet();
    common.value = draftOf(r.settings);
    guardrail.value = guardrailDraftOf(r.settings.guardrailSchemas);
    guardrailBaseline.value = cloneGuardrailDraft(guardrail.value);
    openspecUrl.value = openspecUrlBaseline.value = r.settings.openspecUrl ?? "";
    workerArgs.value = workerArgsBaseline.value = workerArgsOf(r.settings);
    commonBaseline.value = { ...common.value, addDirs: [...common.value.addDirs], servers: common.value.servers && [...common.value.servers] };
  } catch (e) {
    commonError.value = String(e);
  }
}
// The MCPツール tab: a form saves its one connection at once (not with the dialog's 保存). Only `mcpServers` goes, so the other
// settings on the center and the unsaved edits of the other tabs stay as they are. Throws on failure (the form shows it).
async function saveMcpServers(servers: Record<string, unknown>) {
  const r = await centerCommonSettingsUpdate({ mcpServers: servers });
  const text = serversText(r.settings.mcpServers);
  common.value.mcpServers = text;
  if (commonBaseline.value) commonBaseline.value.mcpServers = text;
}
// Throws on failure (save() names which part failed).
async function saveCommon() {
  // mcpServers / memory go only when changed (hidden, they equal the saved text)
  const body = toCenterUpdate(common.value, commonBaseline.value ? { base: commonBaseline.value } : {});
  // Only the changed schemas go (merged by name on the center); none changed → the item is left out (unchanged).
  const schemas = guardrailUpdate(guardrail.value, guardrailBaseline.value);
  if (schemas) body.guardrailSchemas = schemas;
  // Only when changed ("" removes it on the center).
  if (openspecUrl.value !== openspecUrlBaseline.value) body.openspecUrl = openspecUrl.value.trim();
  // Only when changed, as written ("" removes it on the center).
  const args = workerArgsUpdate(workerArgs.value, workerArgsBaseline.value);
  if (args !== undefined) body.workerArgs = args;
  const r = await centerCommonSettingsUpdate(body);
  common.value = draftOf(r.settings);
  guardrail.value = guardrailDraftOf(r.settings.guardrailSchemas);
  guardrailBaseline.value = cloneGuardrailDraft(guardrail.value);
  openspecUrl.value = openspecUrlBaseline.value = r.settings.openspecUrl ?? "";
  workerArgs.value = workerArgsBaseline.value = workerArgsOf(r.settings);
  commonBaseline.value = { ...common.value, addDirs: [...common.value.addDirs], servers: common.value.servers && [...common.value.servers] };
}

const POLL_MS = 1000;
const POLL_TICKS = 5;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = undefined;
}

// A restart takes a moment; follow the status for a few seconds after saving.
function pollStatus() {
  stopPolling();
  let ticks = 0;
  pollTimer = setInterval(() => {
    void refreshStatus();
    if (++ticks >= POLL_TICKS) stopPolling();
  }, POLL_MS);
}

watch(open, (v) => (v ? void load() : stopPolling()), { immediate: true });
// W75: closing the whole dialog (× / Esc) is an explicit close: a named agent's login still starting or
// waiting for a code is cancelled (switching tabs is not).
// Called from the modal's own close (before the content goes away), not from a watcher on `open`.
const namedAgentsSection = ref<{ cancelPending: () => void } | null>(null);
// #261: the MCP Apps panel of the MCPツール tab: it knows which connection declares a direct entry point and opens it.
const mcpDirectPanel = ref<{ directTool: (name: string) => unknown; openDirect: (name: string) => Promise<void>; directBusy: () => boolean; appOpen: () => boolean } | null>(null);
/** W77 (L-b): logins left starting or waiting for a code when the agents tab was left; cancelled only on an explicit close. */
const leftLogins = ref<string[]>([]);
function onAgentsLeft(ids: string[]) {
  leftLogins.value = [...new Set([...leftLogins.value, ...ids])];
}
function onAgentsResumed(id: string) {
  leftLogins.value = leftLogins.value.filter((x) => x !== id);
}
function onModalOpen(v: boolean) {
  if (!v) {
    namedAgentsSection.value?.cancelPending();
    for (const id of leftLogins.value) void agentLoginCancel(id).catch(() => null);
    leftLogins.value = [];
  }
  open.value = v;
}
onBeforeUnmount(stopPolling);

const portError = computed(() => {
  const p = Number(settings.value?.port);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? null : "port は 1〜65535 の整数";
});

// ipChoice "new" counts too: the picked IP is saved even when it equals the current bind.
const dirty = computed(
  () => !!settings.value && (snapshot(settings.value) !== baseline.value || ipChoice.value === "new"),
);

const MIN_TOKEN_LEN = 12;
const tokenError = computed(() =>
  (settings.value?.token.length ?? 0) < MIN_TOKEN_LEN ? `token は ${MIN_TOKEN_LEN} 文字以上` : null,
);

// This machine's addresses. The chosen one is only the host the snippets name (the center listens on all).
const localIps = ref<string[]>([]);
async function loadLocalIps() {
  try {
    localIps.value = await centerLocalIps();
  } catch (e) {
    error.value = String(e);
  }
}
// The saved IP against this machine's addresses now. When it is gone (or the center could not
// listen) the banner at the top lets the user keep it or pick a new one; nothing changes until then.
const ipStatus = ref<CenterIpStatus | null>(null);
// keep: stay with the saved IP. new: a new IP is picked (stored by save). done: it was saved.
const ipChoice = ref<"keep" | "new" | "done" | null>(null);
const newIp = ref("");
async function loadIpStatus() {
  try {
    ipStatus.value = await centerIpStatus();
    newIp.value = ipStatus.value.defaultIp;
  } catch (e) {
    error.value = String(e);
  }
}
const ipBannerVisible = computed(
  () =>
    !!settings.value?.enabled &&
    (!!ipStatus.value?.missing || !!status.value?.bindFailed) &&
    ipChoice.value !== "keep" &&
    ipChoice.value !== "done",
);
function keepIp() {
  ipChoice.value = "keep";
}
function useNewIp(ip: string) {
  newIp.value = ip;
  ipChoice.value = "new";
  if (settings.value) settings.value.bind = ip;
}

// Items for the select: this machine's addresses, plus the saved bind when it is not among them
// (an address that went away), so the current value is never hidden.
const bindItems = computed(() => {
  const b = settings.value?.bind ?? "";
  return b && !localIps.value.includes(b) ? [...localIps.value, b] : localIps.value;
});

// Connection snippets follow the draft port / bind / token, so a regenerated token shows up at once.
const snippets = ref<CenterConnectSnippets | null>(null);
let snippetSeq = 0;
watch(
  () => [settings.value?.enabled, settings.value?.bind, settings.value?.port, settings.value?.token] as const,
  async ([enabled, bind, port, token]) => {
    const seq = ++snippetSeq;
    if (!enabled || !bind || token === undefined || portError.value || tokenError.value) {
      snippets.value = null;
      return;
    }
    try {
      const r = await centerConnectSnippets(bind, Number(port), token);
      if (seq === snippetSeq) snippets.value = r;
    } catch (e) {
      if (seq === snippetSeq) error.value = String(e);
    }
  },
  { immediate: true },
);

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ title: `${what} をコピーした`, color: "success" });
  } catch (e) {
    error.value = `コピーに失敗: ${String(e)}`;
  }
}

const regenerating = ref(false);
async function regenerateToken() {
  if (!settings.value) return;
  regenerating.value = true;
  error.value = null;
  try {
    // Stored and applied (a running center restarts with it) right away; other draft fields stay unsaved.
    const token = await centerRegenerateToken();
    if (baseline.value !== null) baseline.value = JSON.stringify({ ...JSON.parse(baseline.value), token });
    settings.value.token = token;
    await refreshStatus();
    pollStatus();
  } catch (e) {
    error.value = String(e);
  } finally {
    regenerating.value = false;
  }
}

// A center running as a server (bantou-center): named by its IP alone; the port only when it was changed from 7910.
// The key is asked for by the host app on the first connection and never shown here.
const DEFAULT_SERVER_PORT = 7910;
const serverHost = computed(() => settings.value?.server?.host ?? "");
// While the IP is empty there is no `server` to hold the other two fields: what was typed waits here (not saved) and
// joins the `server` the moment an IP is entered.
const pendingPort = ref("");
const pendingToken = ref("");
const serverPort = computed(() =>
  settings.value?.server ? (settings.value.server.port ? String(settings.value.server.port) : "") : pendingPort.value,
);
const serverToken = computed(() => (settings.value?.server ? (settings.value.server.token ?? "") : pendingToken.value));
function setServer(host: string, port: string, token: string) {
  if (!settings.value) return;
  const h = host.trim();
  const p = port.trim();
  const t = token.trim();
  // No IP: no server (a port or a token alone names nothing); they are kept in the pending fields. An empty token has no key: the center's key is used.
  pendingPort.value = h ? "" : p;
  pendingToken.value = h ? "" : t;
  settings.value.server = h
    ? { host: h, ...(p && Number(p) !== DEFAULT_SERVER_PORT ? { port: Number(p) } : {}), ...(t ? { token: t } : {}) }
    : undefined;
}
const serverPortError = computed(() => {
  const p = settings.value?.server?.port;
  return p === undefined || (Number.isInteger(p) && p >= 1 && p <= 65535) ? null : "port は 1〜65535";
});

function clearRemote() {
  if (settings.value) settings.value.remote = undefined;
}

// The desktop talks to another host's center and runs no sidecar of its own: center off with a remote set,
// as SAVED (the settings read when the dialog opened; enabled starts the sidecar and picks the target, see
// center_mcp.rs::select_target). Edits in the dialog do not change it, so switching the center off or on
// here never makes the switch vanish. Known as soon as the settings are loaded. The sidecar-only parts
// (on/off switch, run state, restart count, logs) are not shown then; the remote section
// has a button to start this PC's center instead. Off without a remote (nothing connected yet) is not this case.
// (`remoteOnly` itself is declared next to `settings`, which `load()` sets it from.)
// The switch and the run state show unless remoteOnly; after "この PC の center を起動" (draft enabled) they show too,
// so that the click can be undone.
const sidecarVisible = computed(() => !remoteOnly.value || !!settings.value?.enabled);

const anyDirty = computed(() => dirty.value || commonDirty.value);

// The center view's tabs. Each settings tab is marked while it has a change not saved yet.
type CenterTab = "status" | "local" | "common" | "mcp" | "openspec" | "agents" | "plugins";
const tab = ref<CenterTab>("status");
// #265: while the settings App of a connection is open, the MCPツール tab shows the App in place of the tabs and the table (both are kept).
const mcpAppShown = computed(() => tab.value === "mcp" && !!mcpDirectPanel.value?.appOpen());
const commonTabDirty = computed(
  () =>
    commonBaseline.value !== null &&
    (workerArgs.value !== workerArgsBaseline.value || JSON.stringify(common.value) !== JSON.stringify(commonBaseline.value)),
);
const openspecTabDirty = computed(
  () => commonBaseline.value !== null && (guardrailDirty.value || openspecUrl.value !== openspecUrlBaseline.value),
);
const tabDirty = computed<Record<CenterTab, boolean>>(() => ({
  status: false,
  local: dirty.value,
  common: commonTabDirty.value,
  // a form of the MCPツール tab saves at once: nothing waits for the dialog's 保存
  mcp: false,
  openspec: openspecTabDirty.value,
  agents: false,
  plugins: false,
}));
// "この PC の center" only while this PC's center is used (settings.enabled); without it the tab goes (and, if it was
// open, the view goes back to 状態).
const localTabVisible = computed(() => !!settings.value?.enabled);
const tabItems = computed(() =>
  (
    [
      { value: "status", label: "状態" },
      { value: "local", label: "この PC の center" },
      { value: "common", label: "共通の設定" },
      { value: "mcp", label: "MCPツール" },
      { value: "openspec", label: "OpenSpec" },
      { value: "agents", label: "エージェント" },
      { value: "plugins", label: "エージェントプラグイン管理" },
    ] as const
  )
    .filter((t) => t.value !== "local" || localTabVisible.value)
    .map((t) => ({ ...t })),
);
watch(localTabVisible, (v) => {
  if (!v && tab.value === "local") tab.value = "status";
});

// The tab row is a slide row where the names do not fit in one line (a phone, a narrow window): no name is cut (the
// label's own `truncate` is undone in `tabsUi`), the row slides by finger, wheel and keys, the chosen tab is brought into
// the row's view (on open, on a change, when its 未保存 mark comes), and a faded edge shows the side with more tabs.
// Where the names fit (PC width) nothing slides and the row looks as before.
const centerTabs = ref<ComponentPublicInstance | null>(null);
const tabList = computed(() => ((centerTabs.value?.$el as HTMLElement | undefined)?.querySelector?.<HTMLElement>('[role="tablist"]') ?? null));
// Room kept beside the chosen tab so that the next one peeks in (wider than the faded edge).
const TAB_PEEK = 32;
function revealTab(behavior: ScrollBehavior) {
  const list = tabList.value;
  const active = list?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
  if (!list || !active) return;
  // offsetLeft is from the row's padding edge (the row is `relative`), like scrollLeft.
  const start = active.offsetLeft;
  const end = start + active.offsetWidth;
  let to: number | null = null;
  if (start - TAB_PEEK < list.scrollLeft) to = start - TAB_PEEK;
  else if (end + TAB_PEEK > list.scrollLeft + list.clientWidth) to = Math.min(end + TAB_PEEK - list.clientWidth, start);
  if (to === null) return;
  const max = list.scrollWidth - list.clientWidth;
  list.scrollTo({ left: Math.max(0, Math.min(max, to)), behavior });
}
const tabEdges = ref({ start: false, end: false });
function updateTabEdges() {
  const list = tabList.value;
  if (!list) return;
  const max = list.scrollWidth - list.clientWidth;
  const start = list.scrollLeft > 1;
  const end = list.scrollLeft < max - 1;
  if (start !== tabEdges.value.start || end !== tabEdges.value.end) tabEdges.value = { start, end };
}
// The row and its tabs (read again when a tab comes or goes): a narrower window, a 未保存 mark or a late font change what fits.
const tabSizeTargets = computed(() => {
  const list = tabList.value;
  return list && tabItems.value.length ? [list, ...list.querySelectorAll<HTMLElement>('[role="tab"]')] : [];
});
useResizeObserver(tabSizeTargets, updateTabEdges);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
watch(
  [tabList, tab, () => tabItems.value.length, () => JSON.stringify(tabDirty.value)],
  ([list], [oldList]) => {
    // On open the row is placed at once; afterwards it slides (unless motion is reduced).
    revealTab(list !== oldList || reducedMotion() ? "instant" : "smooth");
    updateTabEdges();
  },
  { flush: "post" },
);
// A vertical wheel (a mouse) over the row slides it sideways; at either end it scrolls the dialog as usual. A sideways
// wheel or a trackpad slides it by itself; ctrl + wheel is the zoom.
function onTabsWheel(e: WheelEvent) {
  const list = tabList.value;
  if (!list || e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  const max = list.scrollWidth - list.clientWidth;
  if (max <= 0) return;
  const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * list.clientWidth : e.deltaY;
  const to = Math.max(0, Math.min(max, list.scrollLeft + step));
  // (scrollLeft can stop a fraction of a pixel short of the end)
  if (Math.abs(to - list.scrollLeft) < 1) return;
  e.preventDefault();
  list.scrollLeft = to;
}
const TAB_FADE = {
  both: "[mask-image:linear-gradient(to_right,transparent,#000_1.5rem,#000_calc(100%_-_1.5rem),transparent)]",
  start: "[mask-image:linear-gradient(to_left,#000_calc(100%_-_1.5rem),transparent)]",
  end: "[mask-image:linear-gradient(to_right,#000_calc(100%_-_1.5rem),transparent)]",
};
const tabsUi = computed(() => {
  const { start, end } = tabEdges.value;
  const fade = start && end ? TAB_FADE.both : start ? TAB_FADE.start : end ? TAB_FADE.end : "";
  return {
    list: `overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${fade}`,
    // px-2 (Nuxt UI's sm is px-2.5): where the row fits, `grow` spreads the room left over, so the tabs look the same; the
    // 24px saved lets the desktop's 6 tabs with 3 未保存 marks fit at 1280 too.
    trigger: "shrink-0 px-2",
    // Nuxt UI's label is `truncate` (a "…" where it is narrower than its name): the whole name in one line instead.
    label: "text-clip whitespace-nowrap",
  };
});
// The menu / header "center を更新" while the center view is open: it goes to 状態 (where the update section is).
// The check itself is CenterStatusPanel's (`checkUpdateRequest`).
watch(
  () => props.checkUpdateRequest,
  (n, o) => {
    if (centerView.value && n && n !== o) tab.value = "status";
  },
);
// The tab that holds what stops (or failed) the save: the save switches to it so the error is seen next to its field.
const commonTabOfError = (): CenterTab => (openspecTabDirty.value && !commonTabDirty.value ? "openspec" : "common");
// The server's port is the connect view's field: the center view cannot show it, so it names where to fix it.
const SERVER_PORT_FIX = "server の port が正しくない（1〜65535）。header の「接続」の画面で server の port を直してから保存する";
// This PC's center's fields (port, token) are checked only while its tab shows: off, they cannot be fixed (no fields) and are
// not what is saved, so a bad saved port or token does not stop saving the common settings or OpenSpec.
const localProblem = computed(() => localTabVisible.value && !!(portError.value || tokenError.value));
function problemTab(): CenterTab | null {
  if (localProblem.value) return "local";
  if (draftError(common.value)) return "common";
  if (guardrailDraftError(guardrail.value)) return "openspec";
  return null;
}
function onSave() {
  if (centerView.value) {
    const t = problemTab();
    if (t) {
      tab.value = t;
      return;
    }
    if (serverPortError.value) {
      error.value = SERVER_PORT_FIX;
      return;
    }
  }
  void save();
}

// One save for both parts; a part with no change calls no API. Common goes first: saving the center
// settings can restart the sidecar or switch the connected center, and the common draft belongs to the
// center it was read from. A failed common save stops there (nothing else is saved, a retry is safe).
// When the center settings then fail, the common part stays saved (no rollback), the dialog stays open
// and the error says which part failed. The dialog closes only when everything changed was saved.
async function save() {
  if (!settings.value || saving.value || !anyDirty.value) return;
  if (serverPortError.value) return;
  // The connect view shows only the server's fields; the rest is the center view's.
  if (centerView.value && (localProblem.value || commonProblem.value)) return;
  saving.value = true;
  error.value = null;
  commonError.value = null;
  let commonSaved = false;
  try {
    if (commonDirty.value) {
      try {
        await saveCommon();
        commonSaved = true;
      } catch (e) {
        commonError.value = String(e);
        if (centerView.value) tab.value = commonTabOfError();
        error.value = `共通の設定の保存に失敗した（center の設定は保存していない）: ${String(e)}`;
        return;
      }
    }
    if (dirty.value) {
      try {
        settings.value = await centerSetSettings({ ...settings.value, port: Number(settings.value.port) });
        // the connection may point at another center now: the approvals' stream is opened again (it was on the old one)
        renewApprovals();
      } catch (e) {
        if (commonSaved) toast.add({ title: "共通の設定を保存した", color: "success" });
        if (centerView.value) tab.value = "local";
        error.value = `center の設定の保存に失敗した${commonSaved ? "（共通の設定は保存済み）" : ""}: ${String(e)}`;
        return;
      }
    }
    toast.add({ title: "設定を保存した", color: "success" });
    open.value = false;
  } finally {
    saving.value = false;
  }
}

const stateColor = { stopped: "neutral", running: "success", restarting: "warning", error: "error", attached: "success" } as const;
// Connected to a center this app did not start (bantou-center on this PC's port). The fields that only reach a center
// this app starts are switched off then: saving them would not change that center, and a changed port would start a
// second center next to it.
const attached = computed(() => status.value?.state === "attached");
// Why the MCP snippet cannot be made now (null: it can). The key comes from the center in use (own, or the attached bantou-center
// on this port), so it needs that center to answer.
const mcpSnippetUnavailable = computed(() => {
  if (portError.value || tokenError.value) return "port と token を正しく入れると作れる";
  const s = status.value;
  if (s?.state === "running" || (s?.state === "attached" && !s.error)) return null;
  if (s?.state === "attached") return "つないでいる center が応えていない（接続を確かめてから）";
  return "center が動いている時だけ作れる";
});
// Attached but that center does not answer us (gone, refuses the token and hands out no key): not a success.
const stateBadgeColor = computed(() => (status.value ? (attached.value && status.value.error ? "warning" : stateColor[status.value.state]) : "neutral"));
</script>

<template>
  <UModal :open="open" :title="centerView ? 'center' : '接続'" :description="centerView ? 'center の状態と設定' : !sidecarVisible ? '接続先 center の設定' : 'この PC の center の起動と、server の center への接続'" :ui="{ content: 'max-w-3xl' }" @update:open="onModalOpen">
    <template #body>
      <div v-if="settings && !centerView" class="flex flex-col gap-4" data-testid="settings-dialog">
        <template v-if="sidecarVisible">
          <span class="text-sm font-semibold">この PC の center</span>
          <USwitch v-model="settings.enabled" label="center を起動する" data-testid="center-enabled" />
        </template>
        <div v-if="!settings.enabled" class="flex flex-col gap-2" data-testid="center-remote-section">
          <span class="text-sm font-semibold">server の center（bantou-center）に接続</span>
          <p class="text-cork-muted text-xs">
            bantou-center が動いている host の IP を入れる（同じ PC なら 127.0.0.1）。port は center 側で変えた時だけ入れる。bearer を入れればその token で接続する。空なら、初めてつないだ時に center が鍵を渡し、この PC が覚える（center 側の設定「鍵を渡す IP の範囲」にこの PC の IP が入っている事）。鍵を受け取った後は、IP を範囲の外の物（例: Tailscale の IP）に替えても、同じ center ならその鍵で入れる。範囲の外からは鍵を受け取れないので、最初は範囲の内の IP（例: 同じ LAN の IP）でつなぐ
          </p>
          <UFormField label="IP">
            <UInput
              :model-value="serverHost"
              placeholder="192.0.2.10"
              class="w-full font-mono"
              data-testid="center-server-host"
              @update:model-value="setServer(String($event), serverPort, serverToken)"
            />
          </UFormField>
          <UFormField label="bearer（空なら鍵で接続）">
            <UInput
              :model-value="serverToken"
              class="w-full font-mono"
              autocomplete="off"
              data-testid="center-server-token"
              @update:model-value="setServer(serverHost, serverPort, String($event))"
            />
          </UFormField>
          <UFormField label="port（空なら 7910）" :error="serverPortError ?? undefined">
            <UInput
              :model-value="serverPort"
              :placeholder="String(DEFAULT_SERVER_PORT)"
              class="w-28 font-mono"
              inputmode="numeric"
              data-testid="center-server-port"
              @update:model-value="setServer(serverHost, String($event), serverToken)"
            />
          </UFormField>
          <div v-if="remoteOnly && settings.server && connection && !connection.connected && connection.lastError" class="flex items-start gap-2">
            <p class="text-cork-danger-text flex-1 text-xs whitespace-pre-wrap" data-testid="center-server-error">{{ connection.lastError }}</p>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="refreshing"
              aria-label="接続をもう一度試す"
              data-testid="center-server-retry"
              @click="refreshConnection(true)"
            />
          </div>
          <div v-if="remoteOnly" class="flex items-center gap-2" data-testid="center-remote-only-hint">
            <UButton
              size="xs"
              variant="outline"
              color="neutral"
              icon="i-lucide-play"
              label="この PC の center を起動"
              data-testid="center-start-sidecar"
              @click="settings.enabled = true"
            />
            <span class="text-cork-muted text-xs">この PC で center を起動する。接続先の設定は保持される（保存で起動）</span>
          </div>
          <div v-if="settings.remote" class="flex items-center gap-2 text-xs" data-testid="center-remote-current">
            <span class="text-cork-muted">接続先:</span>
            <span class="font-mono">{{ settings.remote.url }}</span>
            <span class="text-cork-muted">token {{ settings.remote.token ? "あり" : "なし" }}</span>
            <UButton
              class="ml-auto"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-x"
              label="解除"
              data-testid="center-remote-clear"
              @click="clearRemote"
            />
          </div>
        </div>

        <p v-else class="text-cork-muted text-xs" data-testid="connect-local-note">
          この PC の center を使う。port・token・workspace などは header の「center」の「この PC の center」で変える
        </p>
        <p v-if="error" class="text-cork-danger-text text-xs" data-testid="settings-error">{{ error }}</p>
        <UButton
          class="self-end"
          icon="i-lucide-save"
          label="保存"
          :loading="saving"
          :disabled="!!serverPortError || !anyDirty"
          data-testid="settings-save"
          @click="save"
        />
      </div>
      <div v-else-if="settings" class="flex min-w-0 flex-col gap-4" data-testid="settings-dialog" data-view="center">
        <div v-show="!mcpAppShown" class="min-w-0">
        <UTabs
          ref="centerTabs"
          v-model="tab"
          :items="tabItems"
          :content="false"
          size="sm"
          class="w-full"
          :ui="tabsUi"
          data-testid="center-tabs"
          @wheel="onTabsWheel"
          @scroll.capture="updateTabEdges"
        >
          <!-- UTabs does not render attributes of its items on the triggers: the mark is drawn here so that it can be found -->
          <template #trailing="{ item }">
            <UBadge
              v-if="tabDirty[item.value as CenterTab]"
              label="未保存"
              color="warning"
              variant="subtle"
              size="sm"
              :data-testid="`center-tab-dirty-${item.value}`"
            />
          </template>
        </UTabs>
        </div>
        <div v-show="tab === 'status'" class="flex flex-col gap-4" data-testid="center-tab-panel-status">
          <CenterStatusPanel :active="open" :check-update-on-open="checkUpdateOnOpen" :check-update-request="checkUpdateRequest" />
          <div v-if="settings.enabled" class="border-cork-border flex flex-col gap-2 border-t pt-3" data-testid="center-status-section">
            <div class="flex items-center gap-2">
              <span class="text-sm font-medium">状態</span>
              <UBadge
                v-if="status"
                :color="stateBadgeColor"
                variant="subtle"
                :label="status.state"
                data-testid="center-state"
              />
              <span v-if="status?.pid" class="text-cork-muted text-xs">pid {{ status.pid }}</span>
              <span v-if="status?.restartCount" class="text-cork-muted text-xs" data-testid="center-restart-count"
                >自動再起動 {{ status.restartCount }} 回</span
              >
              <UButton
                class="ml-auto"
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-refresh-cw"
                :loading="refreshing"
                aria-label="状態を更新"
                @click="refreshStatus"
              />
            </div>
            <p v-if="status?.lastExit" class="text-cork-muted text-xs" data-testid="center-last-exit">
              最終の終了理由: {{ status.lastExit }}
            </p>
            <p v-if="status?.error" class="text-cork-danger-text text-xs whitespace-pre-wrap">{{ status.error }}</p>
            <p v-if="attached && !status?.error" class="text-cork-muted text-xs" data-testid="center-attached-note">
              この PC で既に center（bantou-center）が動いているので、起動せずにその center につないだ。その center が止まっても、この app は自分の center を起動しない（bantou-center を使う PC では「center を起動する」を OFF にし、server の IP に 127.0.0.1 を入れる形が標準）
            </p>
            <pre
              v-if="status?.logs.length"
              class="bg-cork-elevated max-h-40 overflow-auto p-2 text-xs"
              data-testid="center-logs"
              >{{ status.logs.join("\n") }}</pre
            >
          </div>
        </div>
        <div v-show="tab === 'local'" class="flex flex-col gap-4" data-testid="center-tab-panel-local">
          <div
            v-if="ipBannerVisible"
            class="border-cork-border bg-cork-elevated flex flex-col gap-2 border p-3 text-xs"
            data-testid="center-ip-banner"
          >
            <p v-if="ipStatus?.missing" data-testid="center-ip-banner-missing">
              保存の IP {{ ipStatus.saved }} は今このマシンに無い。今の候補: {{ ipStatus.ips.join(", ") }}
            </p>
            <p v-if="status?.bindFailed" data-testid="center-ip-banner-bind-failed">
              center が待ち受けに失敗した（port の競合など。ログを参照）。今の候補: {{ ipStatus?.ips.join(", ") }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                size="xs"
                variant="outline"
                color="neutral"
                :label="`前と同じ IP のまま${ipStatus?.saved ? ` (${ipStatus.saved})` : ''}`"
                data-testid="center-ip-keep"
                @click="keepIp"
              />
              <UButton
                size="xs"
                :variant="ipChoice === 'new' ? 'solid' : 'outline'"
                label="新しい IP にする"
                data-testid="center-ip-new"
                @click="useNewIp(newIp)"
              />
              <USelect
                :model-value="newIp"
                :items="localIps"
                size="xs"
                class="w-48"
                data-testid="center-ip-new-select"
                @update:model-value="useNewIp(String($event))"
              />
            </div>
            <p v-if="ipChoice === 'new'" class="text-cork-muted" data-testid="center-ip-banner-hint">
              {{ newIp }} を選んだ。保存すると接続設定に反映する
            </p>
          </div>
          <div v-if="settings.enabled" class="flex flex-col gap-4" data-testid="center-own-section">
          <p v-if="attached" class="text-cork-muted text-xs" data-testid="center-attached-fields-note">
            今つないでいるのは bantou-center の center なので、この app が起こす center の項目（port・IP・token・workspace・claudePath）は変えられない。bantou-center の設定は、その menu bar の「設定」で変える
          </p>
          <fieldset :disabled="attached" class="min-w-0" data-testid="center-own-port-fields">
          <div class="flex gap-3">
            <UFormField label="port" class="w-32" :error="portError ?? undefined">
              <UInput v-model="settings.port" type="number" class="w-full" data-testid="center-port" />
            </UFormField>
            <UFormField label="接続設定の IP（この PC の IP）" class="flex-1" description="接続設定の URL のホストになる IP（既定は外側 IP の先頭）。center 自体は全アドレス（0.0.0.0）で待ち受ける">
              <USelect v-model="settings.bind" :items="bindItems" class="w-full" data-testid="center-bind" />
            </UFormField>
          </div>
          </fieldset>
          <p class="text-cork-danger-text text-xs" data-testid="center-bind-warning">
            center は全アドレスで待ち受ける（接続は token で守られる）
          </p>

          <div v-if="settings.enabled" class="flex flex-col gap-3" data-testid="center-mcp-section">
            <fieldset :disabled="attached" class="min-w-0">
            <UFormField label="Auth Token" :error="tokenError ?? undefined">
              <div class="flex items-center gap-2">
                <UInput v-model="settings.token" class="flex-1 font-mono" autocomplete="off" data-testid="center-token" />
                <UButton
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  icon="i-lucide-copy"
                  aria-label="token をコピー"
                  data-testid="center-token-copy"
                  @click="copy(settings.token, 'token')"
                />
                <UButton
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  icon="i-lucide-refresh-cw"
                  :loading="regenerating"
                  aria-label="token を再生成"
                  data-testid="center-token-regenerate"
                  @click="regenerateToken"
                />
              </div>
            </UFormField>
            </fieldset>
            <UFormField label="desktop 用の接続設定" description="別の PC の bantou desktop に貼る。承認を確定できる鍵（token）入り。Claude の session には下の MCP 用を使う">
              <div v-if="snippets" class="relative">
                <pre
                  class="bg-cork-elevated max-h-48 overflow-auto p-2 pr-10 text-xs"
                  data-testid="center-snippet"
                  >{{ snippets.mcpJson }}</pre
                >
                <UButton
                  class="absolute top-1 right-1"
                  size="xs"
                  variant="ghost"
                  color="neutral"
                  icon="i-lucide-copy"
                  aria-label="desktop 用の接続設定をコピー"
                  data-testid="center-snippet-copy"
                  @click="copy(snippets.mcpJson, 'desktop 用の接続設定')"
                />
              </div>
            </UFormField>
            <McpSnippetField :bind="settings.bind ?? ''" :port="Number(settings.port)" :token="settings.token" :unavailable="mcpSnippetUnavailable" />
          </div>

          <fieldset :disabled="attached" class="flex min-w-0 flex-col gap-4">
          <UFormField label="workspace" description="center が扱う作業ディレクトリ（1 つ）。session を作る時の既定の親。クリックでフォルダ選択ダイアログを開く。無ければ作る">
            <PathField v-model="settings.workspace" can-pick placeholder="~/.bantou" testid="center-workspace" pick-testid="center-workspace-pick" @error="error = $event" />
          </UFormField>

          <UFormField label="claudePath" description="空なら login shell から自動解決">
            <UInput
              :model-value="settings.claudePath ?? ''"
              placeholder="/Users/me/.local/bin/claude"
              class="w-full"
              data-testid="center-claude-path"
              @update:model-value="settings.claudePath = String($event) || undefined"
            />
          </UFormField>
          </fieldset>
          </div>
        </div>
        <section v-show="tab === 'common'" class="flex flex-col gap-2" data-testid="center-common-section">
          <p class="text-cork-muted text-xs">
            つないでいる center が起動する全 session に効く。追加指示は各 session の追加指示の前に、参照フォルダは各 session のものと合わせて渡す。center に保存する
          </p>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <ProjectSettingsFields v-model="common" id-prefix="center-common" :rows="4" no-servers no-mcp-servers :common-notes="agentNotes" :can-pick="commonCanPick" @error="commonError = $event" />
          </fieldset>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <UFormField
              label="worker の claude に足す引数"
              help="書いたまま 1 行で。空白で区切り、'…' や &quot;…&quot; で囲んだ所は 1 つの引数（例: --settings '{&quot;a&quot;:1}'）。server の設定の extraArgs の後ろに付き、次の launch から効く（server の出し直しは要らない）"
            >
              <UInput v-model="workerArgs" class="w-full font-mono" autocomplete="off" spellcheck="false" data-testid="center-worker-args" />
            </UFormField>
          </fieldset>
          <p v-if="draftError(common)" class="text-cork-danger-text text-xs" data-testid="center-common-problem">{{ draftError(common) }}</p>
          <p v-if="commonError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-common-error">
            center から読めない・保存できない: {{ commonError }}
          </p>
        </section>
        <section v-show="tab === 'openspec'" class="flex flex-col gap-2" data-testid="center-openspec-section">
          <p class="text-cork-muted text-xs">つないでいる center が起動する全 session に効く。center に保存する</p>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <UFormField label="openspec-mcp の URL">
              <UInput v-model="openspecUrl" class="w-full font-mono" autocomplete="off" data-testid="center-openspec-url" />
            </UFormField>
          </fieldset>
          <fieldset :disabled="commonBaseline === null" class="min-w-0">
            <GuardrailSchemaEditor v-model="guardrail" id-prefix="center-guardrail" />
          </fieldset>
          <p v-if="guardrailDraftError(guardrail)" class="text-cork-danger-text text-xs" data-testid="center-openspec-problem">{{ guardrailDraftError(guardrail) }}</p>
          <p v-if="commonError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-openspec-error">
            center から読めない・保存できない: {{ commonError }}
          </p>
        </section>
        <section v-show="tab === 'mcp'" class="flex flex-col gap-2" data-testid="center-mcp-tools-section">
          <McpToolsSection v-show="!mcpAppShown" :text="common.mcpServers" :disabled="commonBaseline === null" :save="saveMcpServers">
            <!-- #261: a connection whose server declares a direct entry point gets one button: it opens the UI and runs the tool once. -->
            <template #row-actions="{ server }">
              <UButton
                v-if="mcpDirectPanel?.directTool(server)"
                size="xs"
                color="neutral"
                variant="subtle"
                icon="i-lucide-settings"
                label="設定"
                :disabled="mcpDirectPanel?.directBusy()"
                data-testid="mcp-tools-direct-open"
                :data-name="server"
                @click="mcpDirectPanel?.openDirect(server)"
              />
            </template>
          </McpToolsSection>
          <!-- #265: no list of connections and tools here (the table above is the list); the opened App is shown in this dialog in place of the tabs and the table, and going back shows them again as they were. -->
          <McpAppPanel ref="mcpDirectPanel" id-prefix="center-common" :session="null" :servers-text="common.mcpServers" :direct-entries="tab === 'mcp'" screen />
          <p v-if="commonError" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-mcp-error">
            center から読めない・保存できない: {{ commonError }}
          </p>
        </section>
        <section v-if="tab === 'agents'" class="flex flex-col gap-2" data-testid="center-agents-section">
          <NamedAgentsSection ref="namedAgentsSection" :active="open && tab === 'agents'" @left="onAgentsLeft" @resumed="onAgentsResumed" />
        </section>
        <section v-if="tab === 'plugins'" class="flex flex-col gap-2" data-testid="center-plugins-section">
          <AgentPluginsSection :active="open && tab === 'plugins'" />
        </section>
        <p v-if="error" class="text-cork-danger-text text-xs" data-testid="settings-error">{{ error }}</p>
        <!-- #265: the MCPツール tab saves in its own forms only, so the common save button is not drawn there. What the other tabs
             hold unsaved is kept (their marks stay on the tabs) and is saved from any of them. -->
        <UButton
          v-if="tab !== 'mcp'"
          class="self-end"
          icon="i-lucide-save"
          label="保存"
          :loading="saving"
          :disabled="!anyDirty"
          data-testid="settings-save"
          @click="onSave"
        />
      </div>
      <p v-else-if="error" class="text-cork-danger-text text-xs">{{ error }}</p>
    </template>
  </UModal>
</template>
