// The agent list as one screen reads it (named-agents.md A.5): read once, then kept by `namedAgentChanged`. Without that stream (an older
// center, or a browser that may not keep one more connection, see `canStreamAgents`) it is read again at an interval.
import { onBeforeUnmount, ref } from "vue";
import { canStreamAgents, namedAgentList, namedAgentsHaveModel, namedAgentsLegacy, namedAgentsNoColor, onNamedAgentChanged, type NamedAgent } from "../api/center";
import { onSessionsChanged } from "../api/sessions";
import { isSchemaRejection } from "../api/session-changes-util";
import { setAgentColors, setNamedAgentCount } from "./agentView";
import { agentPollMs, mergeAgentList, type AgentsLoad } from "./namedAgents";

/**
 * `follow`: when the changes are followed. "always": while the screen that shows the list is there (the settings). "empty": only while there
 * is no agent (the first run's note goes away when another screen adds one); with agents it costs nothing but the first read.
 */
export function useAgentList(follow: "always" | "empty" = "always") {
  const state = ref<AgentsLoad>({ kind: "loading" });
  const rows = ref<NamedAgent[]>([]);
  /** The center is older than 0.1.111: no paste. */
  const legacy = ref(false);
  /** The center is older than 0.1.112: no colour, no new-session default (nothing to choose). */
  const noColor = ref(false);
  /** The center has no default-model choice (older than it): the model field says to update the center. */
  const noModel = ref(false);
  let started = false;
  let gone = false;
  let stopStream: (() => void) | null = null;
  let stopSessions: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The stream gives the changes (false: read at an interval). */
  let streaming = false;
  /** The center has no such stream (an older one), or refused it. */
  let rejected = false;
  /** Changes that came while the list was being read: newer than that read's answer. */
  let during: Map<string, NamedAgent | null> | null = null;
  let reads = 0;
  /** When the center last answered the list, and whether a read is going on (see `start`). */
  let answeredAt = 0;
  let reading = false;
  let reopens = 0;
  /** A login succeeded a moment ago: until then the list is read at a short interval (see `agentPollMs`). */
  let soonUntil = 0;

  function show(list: NamedAgent[]) {
    rows.value = list;
    setNamedAgentCount(list.length);
    setAgentColors(list);
    state.value = list.length ? { kind: "ready", rows: list } : { kind: "empty" };
  }
  /** `quiet`: keep what is shown while reading again. */
  async function reload(quiet = true): Promise<void> {
    if (!quiet) state.value = { kind: "loading" };
    const read = ++reads;
    reading = true;
    during = new Map();
    try {
      const list = await namedAgentList();
      const old = await namedAgentsLegacy();
      if (gone || read !== reads) return; // a later read answers
      legacy.value = old;
      noColor.value = await namedAgentsNoColor();
      noModel.value = !(await namedAgentsHaveModel());
      answeredAt = Date.now();
      show(mergeAgentList(list, during));
    } catch (e) {
      if (gone || read !== reads) return;
      if (isSchemaRejection(e)) {
        rows.value = [];
        setNamedAgentCount(0, false);
        setAgentColors(null);
        state.value = { kind: "old" };
      } else if (!quiet || state.value.kind === "loading") state.value = { kind: "error", message: (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "") };
    } finally {
      if (read === reads) {
        reading = false;
        during = null;
        sync();
      }
    }
  }
  /** After a login: read now, and follow the center's check of it. */
  function afterLogin(): Promise<void> {
    soonUntil = Date.now() + 12_000;
    return reload();
  }
  const wanted = () => started && !gone && state.value.kind !== "old" && (follow === "always" || state.value.kind === "empty");
  /** Open or close the stream and the interval for what is shown now. */
  function sync() {
    if (wanted() && canStreamAgents()) stopStream ??= openStream();
    else {
      stopStream?.();
      stopStream = null;
      streaming = rejected = false;
    }
    if (timer) clearTimeout(timer);
    timer = null;
    const ms = wanted() ? agentPollMs(rows.value, { streaming, rejected, soon: Date.now() < soonUntil }) : null;
    if (ms !== null) timer = setTimeout(tick, ms);
  }
  function tick() {
    timer = null;
    // a page nobody looks at is not read; it is read when it is looked at again (onVisible)
    if (typeof document !== "undefined" && document.hidden) return sync();
    void reload();
  }
  function openStream() {
    return onNamedAgentChanged(
      (c) => {
        const agent = c.removed ? null : c.agent;
        during?.set(c.id, agent);
        if (state.value.kind !== "ready" && state.value.kind !== "empty") return; // the list itself is still to come
        show(mergeAgentList(rows.value, new Map([[c.id, agent]])));
        sync();
      },
      (s) => {
        streaming = s === "open";
        rejected = s === "rejected";
        // nothing is replayed to a new stream: a change before it opened has no event
        if (s === "open") void reload();
        else sync();
      },
    );
  }
  function onVisible() {
    if (!document.hidden && wanted() && !streaming) void reload();
  }
  function start(): Promise<void> {
    started = true;
    // the center answered again, or may be another version (`changed` without a name), or a session came: read again. This shares the
    // sessions' stream, no connection of its own. It is also how the first read that came before the center was up is made good.
    stopSessions = onSessionsChanged((c) => {
      const reopened = c.reason === "changed" && c.name === "";
      if (reopened && rejected) {
        // a stream given up is tried again: the center may be a newer one now
        stopStream?.();
        stopStream = null;
        rejected = false;
      }
      // The shared stream's first open comes with the screen's first read: asking again then only queues one more request (on http/1.1 every
      // request waits for the one free connection). A later open is a reconnect: the center may be another one now.
      const atStart = reopened && ++reopens === 1 && (reading || Date.now() - answeredAt < 1_500);
      if ((reopened && !atStart) || c.reason === "created") void reload();
    });
    document.addEventListener("visibilitychange", onVisible);
    return reload(false);
  }
  onBeforeUnmount(() => {
    gone = true;
    stopStream?.();
    stopSessions?.();
    if (timer) clearTimeout(timer);
    if (started) document.removeEventListener("visibilitychange", onVisible);
  });
  return { state, rows, legacy, noColor, noModel, reload, afterLogin, start };
}
