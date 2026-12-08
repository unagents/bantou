import type { Session, SessionActivity } from "../types";

/** What is going on in a session (see `SessionGroup.progress`). */
export interface SessionProgress {
  /** The cap itself is in a turn. */
  cap: boolean;
  subagents: number;
  tasks: number;
  /** Remote-caps (servers) with work left. */
  remote: number;
}

/**
 * The session stopped in the middle of starting, at a screen that asks the person (the center sets `activity` needs-input while its state is still
 * `starting`; no new field). Decided by the state and the activity only. An older center never sends this pair.
 */
export function startupWaiting(r: Session | undefined): boolean {
  return r?.state === "starting" && r.activity === "needs-input";
}

/**
 * The cap's own state of a session row (null: show nothing). Needs a reachable center and a listed session.
 * Priority: needs-input (claude's, or an unanswered worker ask) > remote unreachable > remote lost > remote stopped > claude's own working / idle.
 * Claude's own state needs a connected session; an unanswered worker ask / a remote in trouble is shown whatever the state is.
 * "Work in progress" is another axis (`sessionProgress`): it does not change this state.
 */
export function capActivity(r: Session | undefined, reachable: boolean): SessionActivity | null {
  if (!reachable || !r) return null;
  const a = r.activity === "working" || r.activity === "needs-input" || r.activity === "idle" ? r.activity : null;
  const connected = r.state === "connected";
  if ((connected && a === "needs-input") || startupWaiting(r)) return "needs-input";
  if ((r.remote?.waitingReply ?? 0) > 0) return "needs-input";
  // A server that does not answer / a lost cap: the work left there is not going on.
  if ((r.remote?.unreachable?.length ?? 0) > 0) return "remote-unreachable";
  if ((r.remote?.lost?.length ?? 0) > 0) return "remote-lost";
  // A task failed / the cap stopped without a result, and the master-cap has not dealt with it yet (the mark goes with the next instruction or closing the cap).
  if ((r.remote?.stopped?.length ?? 0) > 0) return "remote-stopped";
  if (!connected) return null;
  return a;
}

/**
 * Work is going on in the session (null: none): the cap is busy, a subagent / background run is going on, or a remote task is running.
 * Independent of `capActivity`: an idle cap can have work in progress, and a cap waiting for a reply can too.
 */
export function sessionProgress(r: Session | undefined, reachable: boolean): SessionProgress | null {
  if (!reachable || !r || r.state !== "connected") return null;
  const cap = r.activity === "working";
  const subagents = r.background?.subagents ?? 0;
  const tasks = r.background?.tasks ?? 0;
  // A remote cap in trouble (unreachable / lost) is not going on: do not count it as running.
  const remote = Math.max(0, (r.remote?.running ?? 0) - (r.remote?.unreachable?.length ?? 0) - (r.remote?.lost?.length ?? 0));
  return cap || subagents > 0 || tasks > 0 || remote > 0 ? { cap, subagents, tasks, remote } : null;
}

/** The number of background runs is unknown (the center refuses with the same sentence). */
export const SLEEP_BLOCK_BACKGROUND_UNKNOWN = "裏の作業が在るか分からないので眠らせられない（数が分かってからもう一度）";

/** Same wording as the center's refusal (`INPUT_LOCKED_SLEEP_REASON`). */
export const SLEEP_BLOCK_INPUT_LOCKED = "起動の途中なので、エージェントが動き始めてからもう一度";

/** Same wording as the center's refusal (`STARTUP_STALL_REASON`). */
export const SLEEP_BLOCK_STARTUP_WAITING = "画面への返事が先に要る（起動の途中で、利用者の確認の画面に止まっている）";

/**
 * Why the sleep button cannot be pressed (null: it can). Sleep writes a handoff first, so it is refused (never "wait for Stop")
 * whenever the session cannot write one: design `sleep-resession.md` U2 A. The same conditions as the center's safety check
 * (`resession.ts` `check`: not running / needs-input / remote running / remote unanswered) plus "work is going on"
 * (`sessionProgress`: the cap busy, subagents, background runs). `needsInput` is the row's own needs-input
 * (a waiting thread counts there too, `SessionGroup.activity`).
 */
export function sleepBlock(r: Session | undefined, reachable: boolean, needsInput = false): string | null {
  if (!reachable || !r) return null;
  if (r.sleeping) return "スリープ中（開くと起きる）";
  if (r.state !== "connected" && r.state !== "starting") return `動いていない（${r.state}）`;
  if (startupWaiting(r)) return SLEEP_BLOCK_STARTUP_WAITING;
  if (r.inputLocked) return SLEEP_BLOCK_INPUT_LOCKED;
  if (needsInput || r.activity === "needs-input") return "利用者の入力待ちの間は眠らせられない";
  const p = sessionProgress(r, reachable);
  if (p) return "作業中は眠らせられない（終わってから）";
  // The agent cannot tell whether background work is going on: the same path as when it is (the center refuses it the same way)
  if (r.backgroundKnown === false) return SLEEP_BLOCK_BACKGROUND_UNKNOWN;
  if ((r.remote?.waitingReply ?? 0) > 0) return "worker への返答待ちがある間は眠らせられない";
  if ((r.remote?.running ?? 0) > 0) return "remote の作業中は眠らせられない（終わってから）";
  return null;
}
