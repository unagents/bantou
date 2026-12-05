import { listSessionChanges, type SessionChange } from "../api";

export type SessionChangesState =
  | { status: "idle" | "loading" }
  | { status: "ready"; changes: SessionChange[] }
  | { status: "error"; message: string };

export function useSessionChanges(selectedSession: () => string | undefined) {
  const state = ref<SessionChangesState>({ status: "idle" });

  watch(selectedSession, async (session, _previous, onCleanup) => {
    if (session === undefined) {
      state.value = { status: "idle" };
      return;
    }

    let current = true;
    onCleanup(() => { current = false; });
    state.value = { status: "loading" };
    try {
      const changes = await listSessionChanges(session);
      if (current) state.value = { status: "ready", changes };
    } catch (error) {
      if (current) state.value = { status: "error", message: String(error) };
    }
  }, { immediate: true });

  return state;
}
