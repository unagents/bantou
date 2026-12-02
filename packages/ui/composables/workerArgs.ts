/**
 * The "arguments added to the worker's claude" field (center-wide setting `workerArgs`; the user's decision D60).
 * One line of text, saved as written. The center splits it on spaces ('…' and "…" keep one argument) when it launches a worker,
 * and the server adds the arguments after its own extraArgs. Changing it needs no server restart: it applies from the next launch.
 */
import type { CenterCommonSettings } from "../types";

/** The field's text from the center-wide settings (not set → ""). */
export function workerArgsOf(settings: Pick<CenterCommonSettings, "workerArgs">): string {
  return typeof settings.workerArgs === "string" ? settings.workerArgs : "";
}

/** What to send on save: the text as written when it changed ("" removes it on the center), otherwise undefined (left out = unchanged). */
export function workerArgsUpdate(value: string, baseline: string): string | undefined {
  return value !== baseline ? value : undefined;
}
