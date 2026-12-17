// U1: the agent list as one screen reads it — read once, then kept by `namedAgentChanged` (no re-read after a check).
// A center without the subscription: a 3 s read while a row is CHECKING (A.5; U2 finishes the fallbacks).
import { onBeforeUnmount, ref } from "vue";
import { namedAgentList, onNamedAgentChanged, type NamedAgent } from "../api/center";
import { isSchemaRejection } from "../api/session-changes-util";
import { setNamedAgentCount } from "./agentView";
import type { AgentsLoad } from "./namedAgents";

export function useAgentList() {
  const state = ref<AgentsLoad>({ kind: "loading" });
  const rows = ref<NamedAgent[]>([]);
  let stopSub: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  let gone = false;

  function apply(list: NamedAgent[]) {
    rows.value = list;
    setNamedAgentCount(list.length);
    state.value = list.length ? { kind: "ready", rows: list } : { kind: "empty" };
    schedule();
  }
  /** `quiet`: keep what is shown while reading again. */
  async function reload(quiet = true): Promise<void> {
    if (!quiet) state.value = { kind: "loading" };
    try {
      apply(await namedAgentList());
    } catch (e) {
      if (isSchemaRejection(e)) {
        rows.value = [];
        setNamedAgentCount(0, false);
        state.value = { kind: "old" };
      } else if (!quiet || state.value.kind === "loading") state.value = { kind: "error", message: (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "") };
    }
  }
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (gone || !polling || !rows.value.some((r) => r.loginStatus === "CHECKING")) return;
    timer = setTimeout(() => void reload(), 3000);
  }
  function start() {
    stopSub = onNamedAgentChanged(
      (c) => {
        if (c.removed) return void reload();
        if (!c.agent) return;
        const i = rows.value.findIndex((r) => r.id === c.id);
        apply(i < 0 ? [...rows.value, c.agent] : rows.value.map((r) => (r.id === c.id ? c.agent! : r)));
      },
      (s) => {
        polling = s === "rejected";
        schedule();
      },
    );
    return reload(false);
  }
  onBeforeUnmount(() => {
    gone = true;
    stopSub?.();
    if (timer) clearTimeout(timer);
  });
  return { state, rows, reload, start };
}
