import type { Session, SessionActivity } from "../types";
import { SLEEP_CONFIRM_BACKGROUND_UNKNOWN, sleepBlock } from "./sessionStatus";

/** What the sleep button needs of a session row (`SessionGroup`). */
export interface SleepButtonSession {
  name: string;
  /** Why the session cannot be put to sleep now (`sleepBlock`; null: it can). Includes "asleep" and "at work". */
  sleepBlock: string | null;
  /** false: the agent cannot tell whether background work is going on (pressing asks the user first). */
  backgroundKnown?: boolean;
}

export interface SleepButtonState {
  disabled: boolean;
  title: string;
}

/**
 * Whether the sleep button can be pressed. It can not whenever the center would refuse (design `sleep-resession.md`, U2 A: asleep,
 * not running, needs-input, at work, remote unfinished / unanswered). The reason is the title. One judgment (`sleepBlock`) for the
 * button and the refusal, so they do not drift apart. No new state.
 */
export function sleepButtonState(g: SleepButtonSession): SleepButtonState {
  if (g.sleepBlock !== null) return { disabled: true, title: g.sleepBlock };
  return { disabled: false, title: "スリープさせる" };
}

/**
 * The button's click: a session that can not sleep now is left alone (the handler is not called). When the number of background runs is
 * unknown, `ask` shows the confirmation (`SLEEP_CONFIRM_BACKGROUND_UNKNOWN`); only when the user chooses to continue does `sleep` run,
 * with the acknowledgement (`true`).
 */
export function clickSleep(g: SleepButtonSession, sleep: (name: string, acknowledgeUnknownBackground?: boolean) => unknown, ask?: (name: string, message: string, proceed: () => void) => void): void {
  if (sleepButtonState(g).disabled) return;
  if (g.backgroundKnown === false) {
    // Without a way to ask, never sleep a session we cannot vouch for.
    ask?.(g.name, SLEEP_CONFIRM_BACKGROUND_UNKNOWN, () => void sleep(g.name, true));
    return;
  }
  void sleep(g.name);
}

/**
 * `sleepBlock` for a board row: the row's own `activity` decides needs-input (a waiting thread on one of the session's tasks
 * makes the row needs-input even when the center says idle; `useBoard` sets that after building the row).
 */
export function rowSleepBlock(r: Session | undefined, reachable: boolean, rowActivity: SessionActivity | null): string | null {
  return sleepBlock(r, reachable, rowActivity === "needs-input");
}
