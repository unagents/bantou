/**
 * E3-A: 起き直した時（起動の restore・process の落ちの後・更新の後）に、会話の最後の turn が turn_end なしで切れていれば、
 * turn_end（interrupted・reason "restart"）を 1 回だけ足す。動作中のまま残った tool_call は error の tool_result で閉じ、
 * 答えを待ったままの ask は cancelled で確定する（起き直した process はその ask を覚えていない）。
 *
 * 足さない時: 最後の意味のある event が turn_end（正常に終わった・既に足した後）、発言がまだ無い。
 * subagent の event（parentToolUseId 在り）と問いは、turn の終わりの見分けに使わない（background の subagent は turn_end の後も event を出す。
 * 本体の turn の途中なら、結果の無い親の tool_call が必ず残っている）。
 * imported = transcript から取り込んだだけの会話。transcript に turn_end は無いので、切れた形が確かな時
 * （最後が user_message・tool_call・tool_result。assistant の text で終わっていれば正常に終わったとみなす）だけ足す。
 */
import type { ConversationHub } from "./conversation-hub.js";
import type { NormalizedOutput } from "./normalize.js";
import type { ConversationEvent } from "./types.js";

export const RESTART_INTERRUPT_REASON = "restart";
export const RESTART_INTERRUPT_TEXT = "再起動で中断した";
/** 止めた為に切れた turn（起き直しではない）で閉じる道具の文。turn_end に reason は付けない（画面は「中断した」） */
export const STOP_INTERRUPT_TEXT = "中断した";
const CENTER = { kind: "center" } as const;
/** 1 回に読む件数と、turn の始まり（最後の turn_end）まで戻る時の上限（件）。 */
const SCAN = 400;
const SCAN_MAX = 10_000;

export function closeOpenTurn(hub: ConversationHub, session: string, o: { sessionId: string; imported?: boolean; /** E6: center が正しく止まった時に busy だった（SavedSession.turnCut）。在れば assistant の text で終わっていても切れた turn とみなす */ stoppedBusy?: boolean; /** 止めた為の中断（既定は起き直し） */ stopped?: boolean; now?: () => number }): boolean {
  let page = hub.page(session, { latest: true }, SCAN);
  let events = page.events;
  // 最後の turn_end（turn の始まり）が見えるまで、古い方へ頁を足して戻る（上限 SCAN_MAX 件）
  for (; !events.some((e) => e.kind === "turn_end") && page.hasOlder && page.oldestSeq !== null && events.length < SCAN_MAX; ) {
    page = hub.page(session, { before: page.oldestSeq }, Math.min(SCAN, SCAN_MAX - events.length));
    if (page.events.length === 0) break;
    events = [...page.events, ...events];
  }
  let last: ConversationEvent | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const k = e.kind;
    if ("parentToolUseId" in e && e.parentToolUseId) continue;
    if (k === "user_message" || k === "assistant_block" || k === "tool_call" || k === "tool_result" || k === "turn_end") {
      last = e;
      break;
    }
  }
  if (!last || last.kind === "turn_end") return false;
  if (o.imported && o.stoppedBusy !== true && last.kind !== "user_message" && last.kind !== "tool_call" && last.kind !== "tool_result") return false;
  // 最後の turn_end より後だけを見る
  let from = 0;
  for (let i = events.length - 1; i >= 0; i--) if (events[i]!.kind === "turn_end") { from = i + 1; break; }
  const tail = events.slice(from);
  const results = new Set(tail.flatMap((e) => (e.kind === "tool_result" ? [e.toolUseId] : [])));
  const resolved = new Set(tail.flatMap((e) => (e.kind === "ask_resolved" ? [e.askId] : [])));
  const at = (o.now ?? Date.now)();
  const push = (event: Record<string, unknown>) => hub.push(session, { type: "event", event: { ...event, at, sessionId: o.sessionId } } as NormalizedOutput);
  for (const e of tail) {
    if (e.kind === "tool_call" && !results.has(e.toolUseId)) {
      results.add(e.toolUseId);
      push({ kind: "tool_result", toolUseId: e.toolUseId, content: o.stopped ? STOP_INTERRUPT_TEXT : RESTART_INTERRUPT_TEXT, isError: true, outcome: "interrupted", ...(e.parentToolUseId ? { parentToolUseId: e.parentToolUseId } : {}) });
    } else if (e.kind === "ask" && !resolved.has(e.askId)) {
      resolved.add(e.askId);
      push({ kind: "ask_resolved", askId: e.askId, decision: "cancelled", by: CENTER });
    }
  }
  push({ kind: "turn_end", result: "interrupted", ...(o.stopped ? {} : { reason: RESTART_INTERRUPT_REASON }) });
  return true;
}
