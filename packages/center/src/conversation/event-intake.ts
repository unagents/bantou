/**
 * 会話の event を hub へ入れる共通の口（claude・codex・jai の会話が同じ物を通す）。#198。
 * center の中だけで使う（外へ出す口は増やさない）。
 *   - take: 取り込みの 1 か所。at・sessionId の付いた出力（確定の event と進行中の差分）を受け、共通の kind 処理（残りの追跡）をしてから hub へ入れる。hub へ入れるのはここだけ。
 *   - body: 契約の event（at・sessionId の無い物）。at・sessionId を 1 回だけ付けて take へ渡す（claude・codex の道、center 自身が足す event）。
 *   - closeLeftovers: 終わりの知らせの来ていない道具と task のうち、run の終わりに残った物だけを閉じる（trackOpen の時だけ。閉じる event も take を通る）。
 * 正規化器の出力（at・sessionId は付与済み）は take へそのまま渡す（jai の道。付け直さない）。
 */
import type { ConversationHub } from "./conversation-hub.js";
import type { NormalizedOutput } from "./normalize.js";
import type { ConversationEventBody } from "./types.js";

export type EventIntakeOptions = {
  hub: ConversationHub;
  session: string;
  now: () => number;
  /** 今の会話の id（途中で替わるので、呼ぶ度に読む） */
  sessionId: () => string;
  /** 残った道具と task を閉じる担当の時だけ true（claude・codex）。jai は正規化器が自分で閉じるので覚えない */
  trackOpen?: boolean;
};

export type EventIntake = ReturnType<typeof createEventIntake>;

export function createEventIntake(o: EventIntakeOptions) {
  const open = o.trackOpen
    ? { calls: new Map<string, string | undefined>(), tasks: new Map<string, Extract<ConversationEventBody, { kind: "task" }>>() }
    : null;
  const track = (e: ConversationEventBody) => {
    if (!open) return;
    if (e.kind === "turn_end") { for (const [id, parent] of open.calls) if (!parent) open.calls.delete(id); } // 本体の道具は turn と一緒に終わる
    else if (e.kind === "tool_call") open.calls.set(e.toolUseId, e.parentToolUseId);
    else if (e.kind === "tool_result") open.calls.delete(e.toolUseId);
    else if (e.kind === "task" && e.taskId !== "") {
      if (e.phase === "notification") open.tasks.delete(e.taskId);
      else open.tasks.set(e.taskId, { ...open.tasks.get(e.taskId), ...e });
    }
  };
  const take = (output: NormalizedOutput | NormalizedOutput[]) => {
    for (const out of Array.isArray(output) ? output : [output]) if (out.type === "event") track(out.event);
    return o.hub.push(o.session, output);
  };
  const body = (e: ConversationEventBody) => take({ type: "event", event: { ...e, at: o.now(), sessionId: o.sessionId() } } as NormalizedOutput);
  const closeLeftovers = (text: string) => {
    if (!open) return;
    for (const [id, parent] of [...open.calls]) body({ kind: "tool_result", toolUseId: id, content: text, isError: true, outcome: "interrupted", ...(parent ? { parentToolUseId: parent } : {}) });
    for (const [id, t] of [...open.tasks]) body({ kind: "task", taskId: id, phase: "notification", ...(t.toolUseId ? { toolUseId: t.toolUseId } : {}), ...(t.taskType ? { taskType: t.taskType } : {}), ...(t.ownedBySubagent ? { ownedBySubagent: true as const } : {}), taskStatus: "stopped" });
    open.calls.clear();
    open.tasks.clear();
  };
  return { take, body, closeLeftovers };
}
