import { eventsFromHook } from "../../src/agents/claude/hook-events.js";
import type { AgentEvent } from "../../src/agents/types.js";

/**
 * 検証用: claude の hook の payload を正規化 event にして、event を受ける機能（外部記憶・承認の知らせ直し・リセッション）へ渡す。
 * 本体は claude の hook を知らないので、payload を event にするのはここ（test の道具）だけ。
 */
export function onHook<A extends unknown[]>(
  target: { onEvents(session: string, events: readonly AgentEvent[], ...rest: A): void },
  session: string,
  payload: unknown,
  ...rest: A
): void {
  target.onEvents(session, eventsFromHook(payload, Date.now), ...rest);
}

/** 検証用: claude の hook の payload を event にして、作業状態の記録（session の store）へ反映する。now は hook に時刻が無い時の at。 */
export function applyHook(
  tracker: { applyEvents(name: string, events: readonly AgentEvent[], startedAt: string | null): boolean },
  name: string,
  payload: unknown,
  startedAt: string | null,
  now: () => number = Date.now,
): boolean {
  return tracker.applyEvents(name, eventsFromHook(payload, now), startedAt);
}
