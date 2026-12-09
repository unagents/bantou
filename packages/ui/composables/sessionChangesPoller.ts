/** How often the changes list is fetched again while it is shown and the window is visible (the only place this interval is set). */
export const SESSION_CHANGES_REFRESH_MS = 15_000;

export type SessionChangesState<T> =
  | { status: "idle" | "loading" }
  | { status: "ready"; changes: T[] }
  | { status: "error"; message: string };

export interface SessionChangesPollerDeps<T> {
  fetch: (session: string) => Promise<T[]>;
  setState: (state: SessionChangesState<T>) => void;
  /** Whether the window is visible (document.visibilityState === "visible"). */
  isVisible: () => boolean;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/**
 * Fetches the selected session's changes, then fetches them again every SESSION_CHANGES_REFRESH_MS while the window is visible.
 * Selecting a session shows "loading" and drops the previous session's answers; a refresh keeps the shown list until its answer
 * arrives, and a failed refresh keeps the last list. A window that becomes visible again is refreshed at once.
 */
export function createSessionChangesPoller<T>(deps: SessionChangesPollerDeps<T>) {
  let session: string | undefined;
  let generation = 0;
  let timer: unknown;
  let inFlight = false;

  const stopTimer = () => {
    if (timer !== undefined) deps.clearTimer(timer);
    timer = undefined;
  };

  const schedule = () => {
    stopTimer();
    if (session !== undefined && deps.isVisible()) timer = deps.setTimer(() => { timer = undefined; void load(false); }, SESSION_CHANGES_REFRESH_MS);
  };

  async function load(initial: boolean) {
    const mine = generation;
    const name = session;
    if (name === undefined) return;
    if (!initial && !deps.isVisible()) return;
    inFlight = true;
    try {
      const changes = await deps.fetch(name);
      if (mine === generation) deps.setState({ status: "ready", changes });
    } catch (error) {
      // A failed refresh keeps the last list; only the first fetch of a selection shows the error.
      if (mine === generation && initial) deps.setState({ status: "error", message: String(error) });
    } finally {
      if (mine === generation) {
        inFlight = false;
        schedule();
      }
    }
  }

  return {
    select(next: string | undefined) {
      generation++;
      inFlight = false;
      stopTimer();
      session = next;
      if (next === undefined) {
        deps.setState({ status: "idle" });
        return;
      }
      deps.setState({ status: "loading" });
      void load(true);
    },
    /** Call when the window's visibility changes: hidden stops the refresh, visible refreshes at once. */
    visibilityChanged() {
      if (!deps.isVisible()) {
        stopTimer();
        return;
      }
      if (session === undefined || inFlight) return;
      stopTimer();
      void load(false);
    },
    dispose() {
      generation++;
      stopTimer();
      session = undefined;
    },
  };
}
