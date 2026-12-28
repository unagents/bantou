// The center's repository connections as one screen reads them. Every screen that shows the list reads it again when another one
// changed it (`repoConnectionsChanged`): the create dialog sees a connection added in the settings opened over it.
import { onBeforeUnmount, ref, watch } from "vue";
import { repoConnectionList } from "../api/repo";
import type { RepoConnection } from "../api/repo-util";

/** `old`: a center without the repository connections (the screens stay as they were). `error`: the read failed. */
export type RepoConnectionsLoad = { kind: "loading" } | { kind: "old" } | { kind: "error"; message: string } | { kind: "ready"; rows: RepoConnection[] };

const rev = ref(0);
/** A connection was added, changed or removed: every list reads again. */
export const repoConnectionsChanged = (): void => void rev.value++;

export function useRepoConnections() {
  const state = ref<RepoConnectionsLoad>({ kind: "loading" });
  let gone = false;
  let reads = 0;
  async function reload(): Promise<void> {
    const read = ++reads;
    try {
      const l = await repoConnectionList();
      if (gone || read !== reads) return;
      state.value = l === null ? { kind: "old" } : { kind: "ready", rows: l };
    } catch (e) {
      if (gone || read !== reads) return;
      state.value = { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
  }
  const stop = watch(rev, () => void reload());
  onBeforeUnmount(() => {
    gone = true;
    stop();
  });
  return { state, reload };
}
