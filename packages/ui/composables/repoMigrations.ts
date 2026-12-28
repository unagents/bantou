// The sessions on their way to the new layout (docs/design/project-repository.md 5), by name: read apart from the session list (a
// center without `repositoryMigration` rejects only this read), once for every screen that shows it, and again when the center says
// its sessions changed (a center's start prepares them; a resession ends one).
import { onBeforeUnmount, ref } from "vue";
import { onSessionsChanged } from "../api";
import { sessionMigrations } from "../api/repo";
import type { RepositoryMigration } from "../api/repo-util";

const rows = ref<Record<string, RepositoryMigration>>({});
let users = 0;
let off: (() => void) | null = null;
let reads = 0;

/** Read again. A failed read keeps what was shown (the mark only helps); an older center shows nothing. */
export async function reloadRepoMigrations(): Promise<void> {
  const read = ++reads;
  try {
    const r = await sessionMigrations();
    if (read === reads) rows.value = r ?? {};
  } catch {
    // kept as it was
  }
}

export function useRepoMigrations() {
  if (users++ === 0) {
    off = onSessionsChanged(() => void reloadRepoMigrations());
    void reloadRepoMigrations();
  }
  onBeforeUnmount(() => {
    if (--users > 0) return;
    off?.();
    off = null;
  });
  return { rows, reload: reloadRepoMigrations };
}
