// Reads one request's detail, and again when the user presses "読み込み直す". No timer: the detail is never read by itself.
// An answer of an older read (or of another request) is dropped by a generation number, so a slow answer never lands
// after a newer one. Pure (no Vue / Nuxt import), tested on its own.
import type { RequestDetailError } from "../api/session-changes-util";
import type { SessionRequestDetail } from "../types";

export interface RequestDetailState {
  /** The last detail read (kept while it is read again, so the screen does not blank). null: none read yet. */
  detail: SessionRequestDetail | null;
  /** Why the last read failed (never an empty detail). null: it did not fail. */
  error: RequestDetailError | null;
  loading: boolean;
}

export interface RequestDetailLoaderDeps {
  fetch: (session: string, id: string) => Promise<SessionRequestDetail>;
  setState: (state: RequestDetailState) => void;
}

export function createRequestDetailLoader(deps: RequestDetailLoaderDeps) {
  let generation = 0;
  let target: { session: string; id: string } | undefined;
  let state: RequestDetailState = { detail: null, error: null, loading: false };

  const set = (next: RequestDetailState) => {
    state = next;
    deps.setState(next);
  };

  async function read() {
    const mine = ++generation;
    const now = target;
    if (!now) return;
    set({ ...state, loading: true });
    try {
      const detail = await deps.fetch(now.session, now.id);
      if (mine === generation) set({ detail, error: null, loading: false });
    } catch (e) {
      // a failure keeps the last detail (if any) beside the reason: the reason is always shown
      if (mine === generation) set({ ...state, error: e as RequestDetailError, loading: false });
    }
  }

  return {
    /** Show another request (or none): the previous one is dropped, and the new one is read at once. */
    select(session: string | undefined, id: string | undefined) {
      generation++;
      if (session === undefined || id === undefined) {
        target = undefined;
        set({ detail: null, error: null, loading: false });
        return;
      }
      target = { session, id };
      state = { detail: null, error: null, loading: false };
      void read();
    },
    /** Read again now (the answer of a read still on its way is dropped). */
    reload() {
      return read();
    },
    dispose() {
      generation++;
      target = undefined;
    },
  };
}
