/**
 * 会話の表示の session（stream の claude）から、今の AgentEvent を作る（計画の単位 B15）。
 * supervisor の状態と、hub に入った確定の event を受け、daemon の agentEvents.publish へ渡す列を作る。
 * これで今の購読者（作業状態・最終メッセージの窓・リセッション・承認の知らせ直し 等）が hooks 無しで動く。
 *
 * 対応:
 *   supervisor starting → ready（初回）      → ready（origin: resume の id で起こしたら resume、それ以外 startup）
 *   supervisor の起こし直し（onRestart）の後の ready → ready（origin: 前の id が在れば resume、無ければ startup）
 *   onSessionId                               → conversation
 *   user_message                              → turn-started（user.text。本文は今の口どおり外部記憶だけが読む）
 *     center の send の無い turn（peer の発言。B22）も normalize が user_message（from peer）を出すので同じく turn-started
 *   assistant_block（text・親無し）           → その turn の最後の text を控える
 *   turn_end                                  → turn-ended（lastMessage = 控えた最後の text）
 *   ask / ask_resolved                        → awaiting-user / awaiting-cleared
 *   task                                      → background（subagents = taskType "local_agent"、tasks = それ以外で background の物。前景の Bash（backgrounded false）は数えず、途中で background に移ったら数える。
 *                                               taskType の無い古い claude は Task・Agent の tool_use に結び付く task を subagent とする。id の対で数え、started +1 / notification −1。起こし直しで 0）
 *   context                                   → usage（B10。claude は get_context_usage の答え、codex は thread/tokenUsage/updated）
 * 会話の本文は log に出さない。
 */
import { errorClassOf } from "../agents/codex/rollout.js";
import type { AgentEvent } from "../agents/types.js";
import type { SupervisorState } from "./conversation-supervisor.js";
import { userMessageDisplayText, type ConversationEvent } from "./types.js";

export type ConversationAgentEventsOptions = {
  publish: (events: AgentEvent[]) => void;
  /** 起動の時に続きの id を渡したか（origin = resume） */
  resumed?: boolean;
  now?: () => number;
};

export interface ConversationAgentEvents {
  onStateChange(state: SupervisorState, prev: SupervisorState, cause?: "output"): void;
  onSessionId(id: string, prev: string | null): void;
  onRestart(info: { attempt: number; sessionId: string | null }): void;
  /** hub に入った確定の event（購読で受けた物。partial は渡さない） */
  onEvent(ev: ConversationEvent): void;
  /** 使用量（B10 が値を入れる口） */
  usage(u: { usedTokens: number | null; windowTokens: number | null; percent: number | null; model?: string }): void;
  /**
   * JAI の使用量の知らせ（agent-bridge の JaiUsageReport）。使用量の経路（AgentEvent の usage）だけへ出す。会話の hub（stream・履歴・保存）には入れない。
   * 時刻は Center が受け取った時刻（別の process の時計は使わない）。測れない = 前の値を消す。窓・％ は null。
   */
  jaiUsage(r: { measured: boolean; usedTokens?: number; runModel?: string; runAgeMs?: number }): void;
}

const ASK_KIND = { permission: "permission", question: "question", plan: "plan" } as const;

export function createConversationAgentEvents(o: ConversationAgentEventsOptions): ConversationAgentEvents {
  const now = o.now ?? Date.now;
  let origin: "startup" | "resume" = o.resumed ? "resume" : "startup";
  let readySent = false;
  let lastText: string | null = null;
  /** turn-started を出して turn-ended をまだ出していない（user_message の無い turn の始まりを busy から補う為。E2-2） */
  let turnOpen = false;
  const openAsks = new Set<string>();
  const tasks = new Set<string>();
  const subagents = new Set<string>();
  /** tool_use id → 道具の名前（task を subagent と background に分ける為。上限つき） */
  const toolNames = new Map<string, string>();
  const emit = (ev: AgentEvent) => o.publish([ev]);

  return {
    onStateChange(state, prev, cause) {
      // claude が自分で始めた turn（user_message も command_lifecycle も無く、出力で busy になった）は turn-started にする
      if (state === "busy" && prev === "ready" && cause === "output" && !turnOpen) {
        turnOpen = true;
        lastText = null;
        emit({ type: "turn-started", at: now() });
      }
      if (state === "ready" && (prev === "starting" || !readySent)) {
        readySent = true;
        emit({ type: "ready", at: now(), origin });
      }
    },
    onSessionId(id) {
      emit({ type: "conversation", at: now(), conversationId: id });
    },
    onRestart(info) {
      origin = info.sessionId ? "resume" : "startup";
      readySent = false;
      lastText = null;
      turnOpen = false;
      openAsks.clear();
      toolNames.clear();
      if (tasks.size > 0 || subagents.size > 0) {
        tasks.clear();
        subagents.clear();
        emit({ type: "background", at: now(), subagents: 0, tasks: 0 });
      }
    },
    onEvent(ev) {
      const at = ev.at;
      switch (ev.kind) {
        case "user_message":
          lastText = null;
          turnOpen = true;
          emit({ type: "turn-started", at, user: { text: userMessageDisplayText(ev.text) } });
          return;
        case "assistant_block":
          if (ev.block === "text" && !ev.parentToolUseId && ev.text.trim() !== "") lastText = ev.text;
          return;
        case "turn_end": {
          const outcome = ev.result === "success" ? "complete" : ev.result === "interrupted" ? "aborted" : "error";
          const lastMessage = lastText;
          lastText = null;
          turnOpen = false;
          emit({ type: "turn-ended", at, outcome, lastMessage, ...(outcome === "error" && ev.reason ? { errorKind: ev.reason, errorClass: errorClassOf(ev.reason) } : {}) });
          return;
        }
        case "ask":
          openAsks.add(ev.askId);
          emit({ type: "awaiting-user", at, kind: ASK_KIND[ev.type] ?? "unknown" });
          return;
        case "ask_resolved":
          if (!openAsks.delete(ev.askId)) return;
          emit({ type: "awaiting-cleared", at });
          return;
        case "tool_call":
          if (!ev.parentToolUseId) {
            toolNames.set(ev.toolUseId, ev.name);
            if (toolNames.size > 500) toolNames.delete(toolNames.keys().next().value as string);
          }
          return;
        case "task": {
          if (ev.taskId === "") return;
          const before = tasks.size + subagents.size * 1000;
          if (ev.phase === "started" || (ev.phase === "updated" && ev.backgrounded === true)) {
            const name = ev.toolUseId ? toolNames.get(ev.toolUseId) : undefined;
            const isSubagent = ev.taskType !== undefined ? ev.taskType === "local_agent" : name === "Task" || name === "Agent";
            if (isSubagent) subagents.add(ev.taskId);
            else if (ev.backgrounded !== false) tasks.add(ev.taskId);
          } else if (ev.phase === "notification") {
            tasks.delete(ev.taskId);
            subagents.delete(ev.taskId);
          }
          if (tasks.size + subagents.size * 1000 !== before) emit({ type: "background", at, subagents: subagents.size, tasks: tasks.size });
          return;
        }
        case "context":
          emit({ type: "usage", at, usedTokens: ev.totalTokens, windowTokens: ev.windowTokens ?? null, percent: ev.percentage, ...(ev.model ? { model: ev.model } : {}) });
          return;
        default:
          return;
      }
    },
    usage(u) {
      emit({ type: "usage", at: now(), ...u });
    },
    jaiUsage(r) {
      const meta = { ...(r.runModel !== undefined ? { runModel: r.runModel } : {}), ...(r.runAgeMs !== undefined ? { runAgeMs: r.runAgeMs } : {}) };
      if (r.measured && typeof r.usedTokens === "number") emit({ type: "usage", at: now(), usedTokens: r.usedTokens, windowTokens: null, percent: null, ...meta });
      else emit({ type: "usage", at: now(), usedTokens: null, windowTokens: null, percent: null, clear: true, ...meta });
    },
  };
}
