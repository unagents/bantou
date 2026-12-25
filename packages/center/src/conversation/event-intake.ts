/**
 * 会話の event を hub へ入れる共通の口（claude・codex・jai の会話が同じ物を通す）。#198。
 * center の中だけで使う（外へ出す口は増やさない）。
 *   - body: 契約の event（at・sessionId の無い物）。ここで at・sessionId を 1 回だけ付けて hub へ入れる（claude・codex の道、center 自身が足す event）。
 *   - outputs: 正規化器の出力（at・sessionId は付与済み。進行中の差分を含む）。付け直さずに hub へ入れる（jai の道）。
 *   - track / closeLeftovers: 終わりの知らせの来ていない道具と task を覚え、run の終わりに残った物だけを閉じる。どちらの道から入った event も同じ所で数える。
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
};

export type EventIntake = ReturnType<typeof createEventIntake>;

export function createEventIntake(o: EventIntakeOptions) {
  const openCalls = new Map<string, string | undefined>();
  const openTasks = new Map<string, Extract<ConversationEventBody, { kind: "task" }>>();
  const body = (e: ConversationEventBody) => o.hub.push(o.session, { type: "event", event: { ...e, at: o.now(), sessionId: o.sessionId() } } as NormalizedOutput);
  const track = (e: ConversationEventBody) => {
    if (e.kind === "turn_end") { for (const [id, parent] of openCalls) if (!parent) openCalls.delete(id); } // 本体の道具は turn と一緒に終わる
    else if (e.kind === "tool_call") openCalls.set(e.toolUseId, e.parentToolUseId);
    else if (e.kind === "tool_result") openCalls.delete(e.toolUseId);
    else if (e.kind === "task" && e.taskId !== "") {
      if (e.phase === "notification") openTasks.delete(e.taskId);
      else openTasks.set(e.taskId, { ...openTasks.get(e.taskId), ...e });
    }
  };
  const closeLeftovers = (text: string) => {
    for (const [id, parent] of openCalls) body({ kind: "tool_result", toolUseId: id, content: text, isError: true, outcome: "interrupted", ...(parent ? { parentToolUseId: parent } : {}) });
    for (const [id, t] of openTasks) body({ kind: "task", taskId: id, phase: "notification", ...(t.toolUseId ? { toolUseId: t.toolUseId } : {}), ...(t.taskType ? { taskType: t.taskType } : {}), ...(t.ownedBySubagent ? { ownedBySubagent: true as const } : {}), taskStatus: "stopped" });
    openCalls.clear();
    openTasks.clear();
  };
  const outputs = (outs: NormalizedOutput[]) => {
    for (const out of outs) if (out.type === "event") track(out.event);
    return o.hub.push(o.session, outs);
  };
  return { body, outputs, track, closeLeftovers };
}
