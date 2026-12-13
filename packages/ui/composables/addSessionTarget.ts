import type { CenterSettings } from "../types";

/** Shown next to a disabled "セッション追加" when there is no center to talk to. */
export const NO_ADD_TARGET_REASON = "接続先の center が無い（「接続」でこの PC の center を有効にするか、server の center を設定する）";

/**
 * "セッション追加" needs a center to talk to. Same rule as `center_mcp.rs::select_target`:
 * this PC's center (enabled), else a server center, else a pasted remote. Returns the reason when there is none.
 */
export function addSessionDisabledReasonOf(s: Pick<CenterSettings, "enabled" | "remote" | "server">): string | null {
  return s.enabled || s.server || s.remote ? null : NO_ADD_TARGET_REASON;
}
