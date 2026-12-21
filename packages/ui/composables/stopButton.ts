import type { Session } from "../types";

/** What the stop / wake-stopped buttons need of a session row (`SessionGroup`). */
export interface StopButtonSession {
  name: string;
  sleeping: boolean;
  unreachable?: boolean;
  state?: Session["state"];
}

/** The confirmation text of "止める" (no handoff is made; the work in progress stops; waking resumes the previous conversation). */
export const STOP_CONFIRM_MESSAGE = "引継ぎを作らずに process を止める。作業中ならその作業は止まる。起こすと前の会話の続きで起きる。";

export interface StopButtonState {
  disabled: boolean;
  title: string;
}

/** The stop button is for a running session (connected / starting): not for a sleeping or already stopped one. */
export function stopButtonState(g: StopButtonSession): StopButtonState {
  if (g.unreachable) return { disabled: true, title: "center につながっていない" };
  if (g.sleeping) return { disabled: true, title: "スリープ中（止める物が無い）" };
  if (g.state === "stopped") return { disabled: true, title: "もう止まっている" };
  return { disabled: false, title: "引継ぎを作らずに止める" };
}

/** Pressing "止める" asks first (`ask`); only the confirmation runs `stop`. */
export function clickStop(g: StopButtonSession, stop: (name: string) => unknown, ask: (name: string, message: string, proceed: () => void) => void): void {
  if (stopButtonState(g).disabled) return;
  ask(g.name, STOP_CONFIRM_MESSAGE, () => void stop(g.name));
}

/** "起こす" is shown for a stopped (not sleeping) session: sleeping ones wake by being opened. */
export function wakeButtonShown(g: StopButtonSession): boolean {
  return !g.sleeping && !g.unreachable && g.state === "stopped";
}
