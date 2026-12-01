import { centerGetSettings } from "../api";
import type { CenterSettings } from "../types";

/**
 * This desktop runs no sidecar of its own and talks to another center: center off with a server (IP) or an old remote set.
 * Pass the SAVED settings (what `center_get_settings` returned), not a draft being edited.
 * The one rule for "is the sidecar running here": `enabled` starts the sidecar and picks the target
 * (center_mcp.rs::select_target). Off without a remote (nothing connected yet) is not this case.
 */
export const isRemoteOnly = (s: Pick<CenterSettings, "enabled" | "remote" | "server">): boolean => !s.enabled && (!!s.remote || !!s.server);

/**
 * Whether the reference-folder rows (`addDirs`) are left out of a settings form. They are paths on the
 * center's host, picked with this PC's folder dialog: meaningful for the own sidecar only.
 * Hidden until the saved settings are read (no flash of the rows); a failed read shows them (as before).
 */
export function useHideAddDirs() {
  const hideAddDirs = ref(true);
  async function refresh() {
    hideAddDirs.value = true;
    try {
      hideAddDirs.value = isRemoteOnly(await centerGetSettings());
    } catch {
      hideAddDirs.value = false;
    }
  }
  return { hideAddDirs, refresh };
}
