import type { Session } from "../types";
import { createWakeMarks, WAKE_MARK_TIMEOUT_MS } from "./wakeMarks";

/** The stop button's icon: not the square of the interrupt (割り込み) buttons in the composer / status bar (the desktop list shows the icon alone), so the two can be told apart. */
export const STOP_ICON = "i-lucide-power";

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

/** The stop button is for a running session (connected / starting): not for a sleeping or already stopped one, nor while its stopSession is being sent (`stopping`). */
export function stopButtonState(g: StopButtonSession, stopping = false): StopButtonState {
  if (g.unreachable) return { disabled: true, title: "center につながっていない" };
  if (stopping) return { disabled: true, title: "止めている" };
  if (g.sleeping) return { disabled: true, title: "スリープ中（止める物が無い）" };
  if (g.state === "stopped") return { disabled: true, title: "もう止まっている" };
  return { disabled: false, title: "引継ぎを作らずに止める" };
}

/** Pressing "止める" asks first (`ask`); only the confirmation runs `stop`. Nothing while its stopSession is being sent (`stopping`). */
export function clickStop(g: StopButtonSession, stop: (name: string) => unknown, ask: (name: string, message: string, proceed: () => void) => void, stopping = false): void {
  if (stopButtonState(g, stopping).disabled) return;
  ask(g.name, STOP_CONFIRM_MESSAGE, () => void stop(g.name));
}

/** "起こす" is shown for a stopped (not sleeping) session: sleeping ones wake by being opened. */
export function wakeButtonShown(g: StopButtonSession): boolean {
  return !g.sleeping && !g.unreachable && g.state === "stopped";
}

/**
 * The sessions whose stopSession is being sent: a marked session is not stopped again (no second press, no second
 * confirmation sending it twice). The mark goes when the request ends (success or failure) or, if it hangs, after
 * `timeoutMs`. Pass a reactive Map so the button sees the marks.
 */
export const createStopMarks = (marks?: Map<string, symbol>, timeoutMs = WAKE_MARK_TIMEOUT_MS) => createWakeMarks(timeoutMs, marks);
