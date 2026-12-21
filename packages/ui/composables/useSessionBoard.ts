import { centerGetSettings, onSessionsChanged, sessionRestart, sleepSession, stopSession, wakeSession } from "#bantou-ui/api";
import { agentName, namedAgentCount } from "./agentView";
import { listIsWhole } from "../api/session-list-notice";
import { agentDeletedNotice } from "../api/session-model-text";
import { addSessionDisabledReasonOf } from "./addSessionTarget";
import { sleepFailedToast } from "./sleepNotice";
import type { SessionGroup, useBoard } from "./useBoard";

type Board = ReturnType<typeof useBoard>;

/** The summary chips: "progress" = work in progress (a separate axis from the cap's state), the rest = the cap's state. */
export type ChipKey = "progress" | "needs-input" | "idle" | "remote-unreachable" | "remote-lost" | "remote-stopped";

/** hideZero: shown only while at least one session is in that state (the three work states are always shown). */
export const ACTIVITY_CHIPS: { key: ChipKey; label: string; icon: string; hideZero?: boolean; cls?: string }[] = [
  { key: "progress", label: "作業進行中", icon: "i-lucide-loader-circle" },
  { key: "needs-input", label: "返答待ち", icon: "i-lucide-message-circle-question" },
  { key: "idle", label: "待機", icon: "i-lucide-circle-check" },
  { key: "remote-unreachable", label: "到達不能", icon: "i-lucide-server-off", hideZero: true, cls: "text-error" },
  { key: "remote-lost", label: "lost", icon: "i-lucide-unplug", hideZero: true, cls: "text-error" },
  { key: "remote-stopped", label: "停止", icon: "i-lucide-octagon-alert", hideZero: true, cls: "text-error" },
];

/**
 * Selection, work-state filter and dialog state of the session board
 * (the connected center's session_list; selection lives in memory only).
 * Layout-free: desktop uses it with 3 columns, web will use the same state with its own screens.
 */
/**
 * How the board picks a session by itself. "first" (default, the desktop): the list's first one when nothing listed is
 * picked. "none": nothing is picked (the web's phone list: no session is opened, so none is woken). `{ only }`: that
 * session alone, once the list has it (the web's `/s/<name>`; nothing else is picked first, so nothing else is woken).
 */
import { createWakeMarks } from "./wakeMarks";
import { createStopMarks } from "./stopButton";
import { reactive } from "vue";

export type SessionPick = "first" | "none" | { only: string };

// Shared by every board (the web remounts the board when the URL moves to another session): a session being woken, until
// the list read after the wake says it is awake, is not woken again (nor longer than WAKE_MARK_TIMEOUT_MS if it hangs).
const waking = createWakeMarks();
// A session whose stopSession is being sent: its stop button is not pressable and a second stop is not sent (reactive: the button sees it).
const stopMarks = createStopMarks(reactive(new Map<string, symbol>()));

export function useSessionBoard(board: Pick<Board, "sessions" | "centerList" | "activityCounts">, opts: { pick?: () => SessionPick } = {}) {
  const { sessions, centerList, activityCounts } = board;
  const { refreshNow: refreshSessions } = useSessionRefresh();
  const toast = useToast();

  // --- session side menu ----------------------------------------------------

  const selectedName = ref<string | null>(null);
  /** A project from the center config (not made by `session_create`) has no settings: the center cannot update it. */
  const fromConfig = (name: string) => centerList.value.sessions.find((r) => r.name === name)?.source === "config";
  /** Session whose project settings dialog is open. */
  const settingsFor = ref<string | null>(null);
  /** Whether the session of the open gear dialog was the selected one when it was opened (the list may refresh before the save returns). */
  let settingsWasSelected = false;
  function openSettings(name: string) {
    settingsWasSelected = selectedName.value === name;
    settingsFor.value = name;
  }
  const settingsDialogOpen = computed({
    get: () => settingsFor.value !== null,
    set: (v) => {
      if (!v) settingsFor.value = null;
    },
  });
  const pickKey = computed(() => {
    const p = opts.pick?.() ?? "first";
    return typeof p === "string" ? p : `only:${p.only}`;
  });
  watch(
    [sessions, pickKey],
    ([list, key]) => {
      if (key === "none") selectedName.value = null;
      else if (key.startsWith("only:")) {
        const n = key.slice("only:".length);
        if (!list.some((g) => g.name === selectedName.value)) selectedName.value = list.some((g) => g.name === n) ? n : null;
      } else if (!list.some((g) => g.name === selectedName.value)) {
        // the list is not whole: the open session may only be missing from it. It stays open (no other one is opened, and woken, in its place)
        if (selectedName.value !== null && !listIsWhole(centerList.value)) return;
        selectedName.value = list[0]?.name ?? null;
      }
    },
    { immediate: true },
  );

  // --- sleep / wake -----------------------------------------------------------

  /** Put a session to sleep (its claude stops; the conversation stays). */
  async function sleep(name: string, acknowledgeUnknownBackground = false) {
    try {
      await sleepSession(name, acknowledgeUnknownBackground);
      toast.add({ title: `${name} にスリープを依頼した`, color: "success" });
    } catch (e) {
      toast.add({ title: `${name} をスリープさせられない`, description: String(e), color: "error" });
    }
    void refreshSessions();
  }
  /** Stop a session's claude without a handoff (the conversation stays; "起こす" brings it back). Not sent again while it is being sent. */
  async function stop(name: string) {
    await stopMarks.run(name, async () => {
      try {
        await stopSession(name);
        toast.add({ title: `${name} を止めた`, color: "success" });
      } catch (e) {
        toast.add({ title: `${name} を止められない`, description: e instanceof Error ? e.message : String(e), color: "error" });
      }
    });
    void refreshSessions();
  }
  /** Whether the session's stopSession is being sent (its stop button is not pressable then). */
  const stopping = (name: string): boolean => stopMarks.has(name);
  /** Wake a stopped (not asleep) session: `wakeSession` does nothing for it, so it is restarted (`restartSession`, the previous conversation continues). */
  async function wakeStopped(name: string) {
    if (waking.has(name)) return;
    await waking.run(name, async () => {
      try {
        await sessionRestart(name);
      } catch (e) {
        toast.add({ title: `${name} を起こせない`, description: e instanceof Error ? e.message : String(e), color: "error" });
      } finally {
        await refreshSessions();
      }
    });
  }
  // The center says a sleep request ended without sleep (the request was lost / skipped at Stop / the stop failed / it expired): show why.
  const offSleepFailed = onSessionsChanged((ev) => {
    const t = sleepFailedToast(ev);
    if (t) toast.add(t);
    // Only the center's automatic move by an agent's removal is told (a change the user made says nothing).
    if (ev.cause === "agent-deleted" && ev.name) void tellAgentDeleted(ev.name);
  });
  async function tellAgentDeleted(name: string) {
    await refreshSessions();
    const s = centerList.value.sessions.find((x) => x.name === name);
    if (!s) return;
    toast.add({ title: agentDeletedNotice(name, s.agentName ?? agentName(s), s.modelLabel ?? s.modelId ?? null), color: "info" });
  }
  onScopeDispose(offSleepFailed);
  /** Opening (selecting) a sleeping session wakes it: its claude starts again with the same conversation. */
  async function wakeIfSleeping(name: string | null) {
    if (name === null || waking.has(name)) return;
    const g = sessions.value.find((x) => x.name === name);
    if (!g?.sleeping || g.unusable) return;
    await waking.run(name, async () => {
      try {
        await wakeSession(name);
      } catch (e) {
        toast.add({ title: `${name} を起こせない`, description: String(e), color: "error" });
      } finally {
        await refreshSessions();
      }
    });
  }
  // A selection change wakes a sleeping session (not a list change: putting the open session to sleep must not wake it again).
  watch(selectedName, (n) => void wakeIfSleeping(n), { immediate: true });
  /** Open a session from the side menu (also the one already open: it wakes if it is asleep). */
  function openSession(name: string) {
    selectedName.value = name;
    void wakeIfSleeping(name);
  }

  // --- work state summary / filter (side menu) -----------------------------

  /** Narrow the rows to one work state (click again to release). Memory only. */
  const activityFilter = ref<ChipKey | null>(null);
  function toggleFilter(k: ChipKey) {
    activityFilter.value = activityFilter.value === k ? null : k;
  }
  // The filter releases itself when no session is in that state any more (otherwise the list would stay empty).
  watch(activityCounts, (c) => {
    if (activityFilter.value && c[activityFilter.value] === 0) activityFilter.value = null;
  });
  const sideRows = computed<SessionGroup[]>(() =>
    activityFilter.value
      ? sessions.value.filter((g) => (activityFilter.value === "progress" ? g.progress !== null : g.activity === activityFilter.value))
      : sessions.value,
  );
  const selectedGroup = computed(() => sessions.value.find((g) => g.name === selectedName.value));

  // --- add session ---------------------------------------------------------

  const addSessionOpen = ref(false);
  const settingsOpen = ref(false);
  const centerOpen = ref(false);

  // "セッション追加" needs a center to talk to (the same rule as the Rust side: enabled, server, remote).
  const targetReason = ref<string | null>(null);
  // U1 (A.4): with no agent at all, adding a session is off, with the reason.
  const addSessionDisabledReason = computed(() => targetReason.value ?? (namedAgentCount.empty ? "先にエージェントを追加する" : null));
  async function refreshAddTarget() {
    try {
      const s = await centerGetSettings();
      targetReason.value = addSessionDisabledReasonOf(s);
    } catch (e) {
      targetReason.value = String(e);
    }
  }
  onMounted(() => void refreshAddTarget());
  // The target may have changed (settings, pasted connection): re-read the center.
  watch(settingsOpen, (v) => {
    if (v) return;
    void refreshAddTarget();
    void refreshSessions();
  });
  /** The gear does not change the selection; a rename only carries it along when the renamed session was the selected one. */
  function onSessionRenamed(_from: string, to: string) {
    if (settingsWasSelected) selectedName.value = to;
  }
  function onSessionUpdated() {
    void refreshSessions();
  }

  function onSessionCreated(name: string) {
    toast.add({ title: `${name} を作成`, color: "success" });
  }

  // --- re-login of the selected session's claude (the center read `Please run /login` from its pty) ---

  const loginOpen = ref(false);
  function onLoggedIn(name: string) {
    toast.add({ title: `${name} に再ログインした`, color: "success" });
    void refreshSessions();
  }

  return {
    selectedName,
    selectedGroup,
    fromConfig,
    settingsFor,
    settingsDialogOpen,
    openSettings,
    activityFilter,
    toggleFilter,
    sideRows,
    addSessionOpen,
    settingsOpen,
    centerOpen,
    addSessionDisabledReason,
    onSessionRenamed,
    onSessionUpdated,
    onSessionCreated,
    loginOpen,
    onLoggedIn,
    sleep,
    stop,
    stopping,
    wakeStopped,
    openSession,
  };
}
