import { listSessionChanges, type SessionChange } from "../api";
import { createSessionChangesPoller, type SessionChangesState as PollerState } from "./sessionChangesPoller";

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

  return state;
}
