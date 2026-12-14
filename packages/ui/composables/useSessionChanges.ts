import { listSessionChanges, type SessionChange } from "../api";
import { createSessionChangesPoller, type SessionChangesState as PollerState } from "./sessionChangesPoller";

/** The key of the "read the list again now" function that `useSessionChanges` provides to the panel. */
export const SESSION_CHANGES_REFRESH = "bantou:session-changes-refresh";

export type SessionChangesState = PollerState<SessionChange>;

export function useSessionChanges(selectedSession: () => string | undefined) {
  const state = ref<SessionChangesState>({ status: "idle" });
  const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

  const poller = createSessionChangesPoller<SessionChange>({
    fetch: listSessionChanges,
    setState: (next) => { state.value = next; },
    isVisible: visible,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  watch(selectedSession, (session) => poller.select(session), { immediate: true });

  const onVisibility = () => poller.visibilityChanged();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  onScopeDispose(() => {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    poller.dispose();
  });

  // The panel below (SessionChangesPanel) reads the list again at once after a request was deleted: it injects this
  // instead of every page that shows the panel passing it down.
  provide(SESSION_CHANGES_REFRESH, () => poller.refreshNow());

  return state;
}
