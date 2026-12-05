import type { CenterSettings } from "../types";

/**
 * This desktop runs no sidecar of its own and talks to another center: center off with a server (IP) or an old remote set.
 * Pass the SAVED settings (what `center_get_settings` returned), not a draft being edited.
 * The one rule for "is the sidecar running here": `enabled` starts the sidecar and picks the target
 * (center_mcp.rs::select_target). Off without a remote (nothing connected yet) is not this case.
 */
export const isRemoteOnly = (s: Pick<CenterSettings, "enabled" | "remote" | "server">): boolean => !s.enabled && (!!s.remote || !!s.server);
