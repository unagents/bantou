import type { SessionActivity } from "../session-activity.js";
import type { AgentEvent } from "./types.js";

/** 裏の作業の数。null = 分からない。 */
export interface BackgroundCount {
  subagents: number | null;
  tasks: number | null;
}

/** 1 つの session の 1 回の起動の中の状態。起動し直したら null から始める。 */
export interface ActivityState {
  turn: boolean;
  needsInput: boolean;
  /** 作業状態が分からない（unknown event の後、次に分かる event が来るまで）。分からない時だけ true で持つ。 */
  unknown?: true;
  /** 最後の数の全置き換えにいた subagent の数。 */
  snapSubagents: number | null;
  /** 全置き換えより後に始まって、まだ終わっていない subagent の id（補助）。 */
  started: ReadonlySet<string>;
  tasks: number | null;
  /** 作業状態が最後に変わった時刻（ISO）。 */
  at: string;
  /** 最後に反映した event の at。これより古い event は捨てる。 */
  ts: number;
}

export interface ActivityView {
  activity: SessionActivity;
  activityAt: string | null;
  background: BackgroundCount;
}

export interface ReduceResult {
  state: ActivityState | null;
  /** 見える状態（作業状態・裏の作業の数）が変わった、または最初の状態ができた。 */
  changed: boolean;
  /** この呼びの events に含まれる最後の応答（空白だけは除く）。反映の可否（古さ）に関係なく取り出す。無ければ null。 */
  message: string | null;
}

const NO_BACKGROUND: BackgroundCount = { subagents: 0, tasks: 0 };

export function activityOf(s: ActivityState): SessionActivity {
  if (s.unknown) return "unknown";
  return s.needsInput ? "needs-input" : s.turn ? "working" : "idle";
}

export function backgroundOf(s: ActivityState): BackgroundCount {
  return { subagents: s.snapSubagents === null ? null : s.snapSubagents + s.started.size, tasks: s.tasks };
}

/** state が無い（まだ event が来ていない・起動し直した）時は unknown。running でない時の unknown は呼ぶ側が決める。 */
export function viewOf(state: ActivityState | null): ActivityView {
  if (!state) return { activity: "unknown", activityAt: null, background: NO_BACKGROUND };
  return { activity: activityOf(state), activityAt: state.at, background: backgroundOf(state) };
}

interface Draft {
  turn: boolean;
  needsInput: boolean;
  unknown?: true;
  snapSubagents: number | null;
  started: Set<string>;
  tasks: number | null;
  at: string;
  ts: number;
}

/** 作業状態に関わる event。それ以外（usage など）は状態に触らない。 */
const STATE_EVENTS: ReadonlySet<AgentEvent["type"]> = new Set(["ready", "turn-started", "turn-ended", "idle", "awaiting-user", "awaiting-cleared", "background", "alive", "unknown"]);

/**
 * 正規化 event の列（1 回の通知で出た物）から、作業状態・裏の作業の数・最後の応答を決める。純粋（入力を変えない）。
 * prev = これまでの state（無ければ null）。nowMs = 今の時刻（作業状態が変わった時刻に使う）。
 * - at が prev.ts より古い event は捨てる（同じ時刻は通す）。最初の state は、状態に関わる event が 1 つ来た時にできる（usage だけでは作らない。分からない時は unknown のまま）。
 * - 状態の決め方は `turn-started` → working、`turn-ended` → idle、`awaiting-user` → needs-input（needs-input が working に勝つ）、`unknown` → unknown（待機中にしない。次の ready・idle・turn-started・turn-ended・awaiting-user で戻る）、`ready` と `idle` → idle（裏の作業は変えない。戻すかは部品が background event で決める）。
 */
export function reduceActivity(prev: ActivityState | null, events: readonly AgentEvent[], nowMs: number): ReduceResult {
  let message: string | null = null;
  for (const e of events) if (e.type === "turn-ended" && e.lastMessage !== null && e.lastMessage.trim() !== "") message = e.lastMessage;
  let d: Draft | null = null;
  for (const e of events) {
    if (!STATE_EVENTS.has(e.type)) continue;
    const ts = (d ?? prev)?.ts;
    if (ts !== undefined && e.at < ts) continue;
    d ??= prev
      ? { ...prev, started: new Set(prev.started) }
      : { turn: false, needsInput: false, snapSubagents: 0, started: new Set(), tasks: 0, at: new Date(nowMs).toISOString(), ts: e.at };
    d.ts = e.at;
    // 作業状態が分かる event は、分からない状態を終わらせる（裏の作業の数・順序の印・解除は、分かった事にならない）
    if (e.type === "ready" || e.type === "idle" || e.type === "turn-started" || e.type === "turn-ended" || e.type === "awaiting-user") delete d.unknown;
    switch (e.type) {
      case "unknown":
        d.unknown = true;
        d.turn = false;
        d.needsInput = false;
        break;
      case "ready":
      case "idle":
        d.turn = false;
        d.needsInput = false;
        break;
      case "turn-started":
        d.turn = true;
        d.needsInput = false;
        break;
      case "turn-ended":
        d.turn = false;
        d.needsInput = false;
        break;
      case "awaiting-user":
        d.needsInput = true;
        break;
      case "awaiting-cleared":
        d.needsInput = false;
        break;
      case "background": {
        const counted = e.subagents !== null || e.tasks !== null;
        if (e.agent?.phase === "started") d.started.add(e.agent.id);
        else if (e.agent?.phase === "stopped" && !counted) d.started.delete(e.agent.id);
        else {
          d.snapSubagents = e.subagents;
          d.tasks = e.tasks;
          d.started.clear();
        }
        break;
      }
      default:
        break; // alive: 順序の印だけ進める
    }
  }
  if (!d) return { state: prev, changed: false, message };
  const next: ActivityState = d;
  const changed = !prev || activityOf(prev) !== activityOf(next) || !sameBackground(backgroundOf(prev), backgroundOf(next));
  if (prev && activityOf(prev) !== activityOf(next)) next.at = new Date(nowMs).toISOString();
  return { state: next, changed, message };
}

const sameBackground = (a: BackgroundCount, b: BackgroundCount): boolean => a.subagents === b.subagents && a.tasks === b.tasks;
