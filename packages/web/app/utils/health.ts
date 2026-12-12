/** `GET /api/health` (web backend only; not a command of the center contract). */
export interface WebHealth {
  status: "ok" | "no-target" | "unreachable";
  connected: boolean;
  source?: "remote" | "sidecar";
  /** Why it is not connected, as a kind (the backend never sends the destination). */
  kind?: "no-target" | "refused" | "timeout" | "dns" | "host-unreachable" | "auth" | "error";
  /** A fixed sentence for `kind`. */
  reason?: string;
}

/** Read the backend's view of the center; null when the backend itself does not answer. */
export async function fetchHealth(): Promise<WebHealth | null> {
  try {
    const res = await fetch("/api/health", { cache: "no-store", redirect: "manual" });
    if (!res.ok) return null;
    return (await res.json()) as WebHealth;
  } catch {
    return null;
  }
}
