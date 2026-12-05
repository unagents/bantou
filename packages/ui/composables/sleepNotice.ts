import type { SessionsChange } from "../api";

/** The toast for a center `sessionsChanged` event that says a sleep request did not end in sleep (reason `sleepFailed`); null for every other event. */
export function sleepFailedToast(ev: SessionsChange): { title: string; description: string; color: "error" } | null {
  if (ev.reason !== "sleepFailed" || ev.name === "") return null;
  return { title: `${ev.name} はスリープに至らなかった`, description: ev.detail || "スリープに至らなかった", color: "error" };
}
