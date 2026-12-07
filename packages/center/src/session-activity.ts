import type { EventHub } from "./events.js";
import { reduceActivity, viewOf, type ActivityState, type BackgroundCount } from "./agents/activity.js";
import { eventsFromHook } from "./agents/claude/hook-events.js";
import type { AgentEvent } from "./agents/types.js";

/** session の作業状態。 */
export type SessionActivity = "working" | "needs-input" | "idle" | "unknown";

/** turn の終わりの最後の応答があれば、届いた時刻を付けて hub に流す（GET /events の session-message）。 */
export function publishLastMessage(hub: Pick<EventHub, "publishMessage">, session: string, events: readonly AgentEvent[], now: () => number = Date.now): void {
  for (const e of events) {
    if (e.type === "turn-ended" && e.lastMessage !== null && e.lastMessage.trim() !== "") hub.publishMessage({ session, text: e.lastMessage, at: new Date(now()).toISOString() });
  }
}

/** session の中で続いている作業（本体の turn とは別）。subagents = 動いている subagent の数、tasks = background の shell / monitor / workflow などの数。 */
export type SessionBackground = { subagents: number; tasks: number };

export interface SessionActivityView {
  /** 本体の状態。working = turn の実行中で利用者の入力に反応できない / needs-input = 利用者の返答待ち / idle = 待機（subagent や background が動いていても idle）。 */
  activity: SessionActivity;
  /** 最後に状態が変わった時刻（ISO）。unknown の時は null。 */
  activityAt: string | null;
  /** 本体とは別に続いている作業。unknown の時は 0 / 0。 */
  background: SessionBackground;
}

export interface SessionActivityTracker {
  /**
   * 1 回の通知で出た event の列を反映する。startedAt = その session の今回の起動時刻（起動し直したら前の状態は捨てる）。
   * 見える状態（activity・background）が変わったら true。
   */
  applyEvents(name: string, events: readonly AgentEvent[], startedAt: string | null): boolean;
  /** 検証用: claude の hook の payload を event にして反映する（本番の配線は applyEvents）。 */
  apply(name: string, payload: unknown, startedAt: string | null): boolean;
  /** running でない・起動し直した・まだ event が来ていない時は unknown。 */
  get(name: string, startedAt: string | null, running: boolean): SessionActivityView;
  forget(name: string): void;
}

const noNulls = (b: BackgroundCount): SessionBackground => ({ subagents: b.subagents ?? 0, tasks: b.tasks ?? 0 });

/** 保持はメモリのみ。center が再起動したら unknown から始まる。 */
export function createSessionActivityTracker(opts: { now?: () => number } = {}): SessionActivityTracker {
  const now = opts.now ?? Date.now;
  const held = new Map<string, { startedAt: string; state: ActivityState }>();
  const applyEvents = (name: string, events: readonly AgentEvent[], startedAt: string | null): boolean => {
    if (!startedAt || events.length === 0) return false;
    const prev = held.get(name);
    const r = reduceActivity(prev?.startedAt === startedAt ? prev.state : null, events, now());
    if (r.state) held.set(name, { startedAt, state: r.state });
    return r.changed;
  };
  return {
    applyEvents,
    apply: (name, payload, startedAt) => applyEvents(name, eventsFromHook(payload, now), startedAt),
    get(name, startedAt, running) {
      const h = held.get(name);
      if (!running || !h || h.startedAt !== startedAt) return { activity: "unknown", activityAt: null, background: { subagents: 0, tasks: 0 } };
      const v = viewOf(h.state);
      return { activity: v.activity, activityAt: v.activityAt, background: noNulls(v.background) };
    },
    forget: (name) => void held.delete(name),
  };
}
