import type { UnlistenFn } from "~/tauri";
import { useIntervalFn } from "@vueuse/core";
import { listSessions, onSessionListChanged } from "../api";
import { listIsWhole } from "../api/session-list-notice";
import { pruneComposerDrafts } from "./composerDrafts";
import { rowSleepBlock } from "./sleepButton";
import { DEFAULT_AGENT, agentMarkText, agentMissing, modelRefused, agentOf, agentTip, agentUnusable } from "./agentView";
import { namedAgentShown } from "./namedAgents";
import type { ChipKey } from "./useSessionBoard";
import { capActivity, sessionProgress, UNKNOWN_ACTIVITY_GRACE_MS, startupWaiting, type SessionProgress } from "./sessionStatus";
import type { CenterAuthState, ContextUsage, RemoteIssue, Session, SessionActivity, SessionList } from "../types";

/** How often the time-based display (the grace of an `unknown` activity) is re-evaluated. */
const TICK_MS = 5000;

export interface SessionGroup {
  name: string;
  /** The center could not be asked at the latest read (this row is from the last list that could be fetched). */
  unreachable: boolean;
  /** Why the center could not be asked. */
  reason: string | null;
  /** The session's context usage from the center (null: none). */
  contextUsage: ContextUsage | null;
  /** The session was started with the center's session instructions. */
  instructions: boolean;
  /**
   * Work state shown on the side row (null: show nothing). The center's `activity` (unknown → null), and only while the center
   * could be asked and the session is connected (stopped / starting / error keep their own display).
   */
  activity: SessionActivity | null;
  /**
   * Work is going on in the session: the cap is busy, a subagent / background run is going on, or a remote task is running.
   * Independent of `activity` (an idle cap can have work in progress).
   */
  progress: SessionProgress | null;
  /** Unanswered worker asks / approvals on this session's remote-caps (already counted in a "needs-input" activity). */
  remoteWaiting: number;
  /** Remote-caps in trouble (the tooltip of "remote-unreachable" / "remote-lost" names the servers). Empty while the center could not be asked. */
  remoteIssues: { unreachable: RemoteIssue[]; lost: RemoteIssue[]; stopped: RemoteIssue[] };
  /** The session is asleep (the center's `sleeping`): its claude is stopped; opening it wakes it. */
  sleeping: boolean;
  /** The center's session state (null: unknown / not listed). A stopped (not asleep) session has its claude down; "起こす" restarts it. */
  state?: Session["state"];
  /** Why the sleep button cannot be pressed (null: it can). Same conditions as the center's refusal (`sleepBlock`). */
  sleepBlock: string | null;
  /** The agent of the session (`claude`, `codex`, …). */
  agent: string;
  /** 0.1.112: the named agent's id (its colour is the icon's colour; no text of the agent is shown on the row). */
  agentId: string | null;
  /** The agent's name for the "cannot open" message only (null: claude). */
  agentText: string | null;
  /** The agent mark's tooltip. */
  agentTip: string;
  /** W33: what the agent + model mark shows (`model` absent: an older center that does not tell it). */
  modelMark: Pick<Session, "agent" | "capabilities" | "model" | "effectiveModel" | "agentName" | "agentId">;
  /** Why this center cannot run the session's agent (null: it can). Such a session has no terminal and cannot be woken or put to sleep. */
  unusable: string | null;
  /** W54: the session's named agent cannot be found (the reason; null = found). */
  agentMissing: string | null;
  /** The center refused to start the session for its model (the reason; null = not that case). */
  modelRefused: string | null;
  /** The agent can report the number of background runs (false: not known, so none is counted). */
  backgroundKnown: boolean;
  /** The claude's auth state as the center reports it (null: not reported). */
  auth: CenterAuthState | null;
  /** The center holds the user's input right after the session was woken (the center's `inputLocked`; false on an older center). */
  inputLocked: boolean;
  /** Stopped in the middle of starting at a screen that asks the person (state starting + needs-input). The terminal says so; the row shows needs-input. */
  startupWaiting: boolean;
  /** Why the last `/login` failed (center's `loginError`). */
  loginError: string | null;
  /** C3: the session is shown as a conversation (`conversation`) or a terminal (`terminal`; also an older center). */
  view: "conversation" | "terminal";
}

/** Board state: the connected center's sessions, one row each. */
export function useBoard() {
  /** The connected center's `session_list` as last fetched (cached on the Rust side). */
  const centerList = ref<SessionList>({ sessions: [], reachable: true, reason: null, rev: -1 });
  /**
   * The list arrives from several places in no fixed order (start-up read, the change event,
   * the refresh). Keep the highest `rev`: a late older read must not bring back a list
   * that was already replaced (the Rust side only emits the event when the content changes, so
   * a stale list would stay).
   */
  function setCenterList(next: SessionList) {
    if (next.rev < centerList.value.rev) return;
    centerList.value = next;
    // only a whole list says that a session is gone (with a `reason` it may only be missing from it: its draft stays)
    if (listIsWhole(next) && next.rev >= 0) pruneComposerDrafts(next.sessions.map((s) => s.name));
    // When each session was first seen connected (an `unknown` activity is shown only after `UNKNOWN_ACTIVITY_GRACE_MS`).
    const t = Date.now();
    const seen: Record<string, number> = {};
    for (const s of next.sessions) if (s.state === "connected") seen[s.name] = connectedSince[s.name] ?? t;
    connectedSince = seen;
    if (unknownTimer) clearTimeout(unknownTimer);
    unknownTimer = next.sessions.some((s) => s.state === "connected" && s.activity === "unknown")
      ? setTimeout(() => (now.value = Date.now()), UNKNOWN_ACTIVITY_GRACE_MS + 50)
      : null;
  }
  let connectedSince: Record<string, number> = {};
  let unknownTimer: ReturnType<typeof setTimeout> | null = null;
  const now = ref(Date.now());
  useIntervalFn(() => {
    now.value = Date.now();
  }, TICK_MS);

  async function refresh() {
    setCenterList(await listSessions());
  }

  const sessions = computed<SessionGroup[]>(() => {
    const map = new Map<string, SessionGroup>();
    const find = (name: string) => centerList.value.sessions.find((x) => x.name === name);
    const centerActivity = (name: string) => {
      const since = connectedSince[name];
      return capActivity(find(name), centerList.value.reachable, since === undefined ? undefined : now.value - since);
    };
    const progressOf = (name: string) => sessionProgress(find(name), centerList.value.reachable);
    const remoteWaiting = (name: string): number => {
      if (!centerList.value.reachable) return 0;
      return centerList.value.sessions.find((x) => x.name === name)?.remote?.waitingReply ?? 0;
    };
    const remoteIssues = (name: string): { unreachable: RemoteIssue[]; lost: RemoteIssue[]; stopped: RemoteIssue[] } => {
      const r = centerList.value.reachable ? centerList.value.sessions.find((x) => x.name === name)?.remote : null;
      return { unreachable: r?.unreachable ?? [], lost: r?.lost ?? [], stopped: r?.stopped ?? [] };
    };
    const group = (name: string) => {
      let g = map.get(name);
      if (!g) {
        g = {
          name,
          unreachable: !centerList.value.reachable,
          reason: centerList.value.reason,
          contextUsage: centerList.value.sessions.find((r) => r.name === name)?.contextUsage ?? null,
          instructions: centerList.value.sessions.find((r) => r.name === name)?.instructions ?? false,
          activity: centerActivity(name),
          progress: progressOf(name),
          remoteWaiting: remoteWaiting(name),
          remoteIssues: remoteIssues(name),
          agent: DEFAULT_AGENT,
          agentId: null,
          agentText: null,
          agentTip: "",
          modelMark: {},
          unusable: null,
          agentMissing: null,
          modelRefused: null,
          backgroundKnown: true,
          sleeping: false,
          sleepBlock: null,
          auth: null,
          inputLocked: false,
          startupWaiting: false,
          loginError: null,
          view: "terminal",
        };
        map.set(name, g);
      }
      return g;
    };
    for (const r of centerList.value.sessions) {
      const g = group(r.name);
      g.sleeping = r.sleeping === true;
      g.state = r.state;
      g.agent = agentOf(r);
      g.agentText = agentMarkText(r);
      g.agentTip = agentTip(r);
      g.agentId = r.agentId ?? null;
      g.modelMark = { agent: r.agent, capabilities: r.capabilities, model: r.model, effectiveModel: r.effectiveModel, agentId: r.agentId, agentName: r.agentName };
      // W41: a named agent (not the kind's default) is shown by its name (the row and the header mark).
      if (namedAgentShown(r)) {
        g.agentText = r.agentName ?? g.agentText;
        g.modelMark = { ...g.modelMark, agentName: r.agentName };
      }
      g.unusable = agentUnusable(r);
      g.agentMissing = agentMissing(r);
      g.modelRefused = modelRefused(r);
      g.backgroundKnown = r.backgroundKnown !== false && r.capabilities?.backgroundCount !== false;
      g.auth = r.auth ?? null;
      g.loginError = r.loginError ?? null;
      g.inputLocked = r.inputLocked === true;
      g.view = r.view === "conversation" ? "conversation" : "terminal";
      g.startupWaiting = startupWaiting(r);
    }
    for (const g of map.values()) g.sleepBlock = g.unusable ? `使えない: ${g.unusable}` : rowSleepBlock(find(g.name), centerList.value.reachable, g.activity);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  /** Sessions per work state (the side menu summary). */
  const activityCounts = computed<Record<ChipKey, number>>(() => {
    const c: Record<ChipKey, number> = { progress: 0, "needs-input": 0, idle: 0, "remote-unreachable": 0, "remote-lost": 0, "remote-stopped": 0 };
    // "progress" (work in progress) is counted apart from the cap's state: a session can be in both (an idle cap with a subagent running).
    // "working" (the cap itself busy) is in progress, so it has no chip of its own. "remote-unreachable" / "remote-lost" have their own chips (shown only while someone is in that state).
    for (const g of sessions.value) {
      if (g.progress) c.progress++;
      // "unknown" (the state cannot be read) is in no chip: neither idle nor working nor waiting.
      if (g.activity && g.activity !== "working" && g.activity !== "unknown") c[g.activity]++;
    }
    return c;
  });

  let unlistenSessions: UnlistenFn | null = null;
  onMounted(async () => {
    unlistenSessions = onSessionListChanged(async () => {
      setCenterList(await listSessions());
    });
    // A change before the listener was registered has no event: read once more now.
    setCenterList(await listSessions());
  });
  onBeforeUnmount(() => {
    if (unknownTimer) clearTimeout(unknownTimer);
    unlistenSessions?.();
  });

  return { centerList, sessions, activityCounts, refresh };
}
