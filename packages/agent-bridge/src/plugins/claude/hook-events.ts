import { HOOK_EVENTS, HOOK_TS_FIELD } from "./hook-config.js";
import type { AgentEvent } from "../shared/agent-event.js";

/** claude の hook（部品の中だけで使う。本体の口には出さない）を正規化 event に変える。 */

const TRACKED: ReadonlySet<string> = new Set(HOOK_EVENTS);
const QUESTION_TOOLS = new Set(["AskUserQuestion"]);
const PLAN_TOOLS = new Set(["ExitPlanMode"]);
const AWAITING_NOTIFICATIONS: Readonly<Record<string, "permission" | "question" | "unknown">> = {
  permission_prompt: "permission",
  elicitation_dialog: "question",
  elicitation_url_dialog: "question",
  agent_needs_input: "unknown",
};

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** background_tasks の数え方（excludeId = いま終わった subagent 自身）。無い・配列でない時は null。 */
function countBackground(p: Record<string, unknown>, excludeId?: string): { subagents: number; tasks: number } | null {
  const list = p.background_tasks;
  if (!Array.isArray(list)) return null;
  let subagents = 0;
  let tasks = 0;
  for (const t of list) {
    const r = typeof t === "object" && t !== null ? (t as Record<string, unknown>) : {};
    if (excludeId !== undefined && r.id === excludeId) continue;
    if (r.type === "subagent") subagents++;
    else tasks++;
  }
  return { subagents, tasks };
}

/**
 * hook の stdin JSON 1 件を、正規化 event の列にする。純粋。投げない。
 * 状態に関わらない物（未対応の event・壊れた入力・compact の SessionStart など）は空の列。
 * at = bantou_ts（無ければ now()）。1 件から出る event は同じ at。
 */
export function eventsFromHook(payload: unknown, now: () => number): AgentEvent[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return [];
  const p = payload as Record<string, unknown>;
  const name = str(p.hook_event_name);
  if (!name || !TRACKED.has(name)) return [];
  const rawTs = p[HOOK_TS_FIELD];
  const at = typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : now();
  const rawAgentId = str(p.agent_id);
  const agentId = rawAgentId || undefined;
  const alive: AgentEvent = { type: "alive", at };

  switch (name) {
    case "SessionStart":
      if (str(p.source) === "compact") return [];
      // claude の SessionStart は会話の始まり: 裏の作業の数も 0 に戻す
      return [{ type: "ready", at, origin: p.source === "startup" ? "startup" : p.source === "resume" ? "resume" : "other" }, { type: "background", at, subagents: 0, tasks: 0 }];
    case "SubagentStart":
      return agentId ? [{ type: "background", at, subagents: null, tasks: null, agent: { id: agentId, phase: "started" } }] : [alive];
    case "SubagentStop": {
      const bg = countBackground(p, rawAgentId);
      if (bg) return [{ type: "background", at, ...bg, ...(agentId ? { agent: { id: agentId, phase: "stopped" as const } } : {}) }];
      return agentId ? [{ type: "background", at, subagents: null, tasks: null, agent: { id: agentId, phase: "stopped" } }] : [alive];
    }
    case "Stop":
    case "StopFailure": {
      const last = name === "Stop" ? str(p.last_assistant_message) : undefined;
      const ended: AgentEvent =
        name === "Stop"
          ? { type: "turn-ended", at, outcome: "complete", lastMessage: last !== undefined && last.trim() !== "" ? last : null, ...(str(p.prompt_id) !== undefined ? { promptId: str(p.prompt_id)! } : {}) }
          : { type: "turn-ended", at, outcome: "error", lastMessage: null, errorKind: str(p.error) ?? "unknown" };
      const bg = countBackground(p);
      return bg ? [ended, { type: "background", at, ...bg }] : [ended];
    }
  }

  // 残りは turn の中の hook。利用者の返答待ち・実行中・待機のどれか（無ければ null）
  const tool = str(p.tool_name) ?? "";
  let awaiting: "permission" | "question" | "plan" | "unknown" | null = null;
  let base: "working" | "idle" | null = null;
  if (name === "PermissionRequest") awaiting = "permission";
  else if (name === "PreToolUse") {
    if (QUESTION_TOOLS.has(tool)) awaiting = "question";
    else if (PLAN_TOOLS.has(tool)) awaiting = "plan";
    else base = "working";
  } else if (name === "Notification") {
    const t = str(p.notification_type) ?? "";
    if (t in AWAITING_NOTIFICATIONS) awaiting = AWAITING_NOTIFICATIONS[t]!;
    else if (t === "idle_prompt") base = "idle";
  } else base = "working"; // UserPromptSubmit / PostToolUse / PostToolUseFailure / PermissionDenied

  if (awaiting) return [{ type: "awaiting-user", at, kind: awaiting }];
  // subagent の中の hook は、本体の turn の状態を変えない。tool が動いた時だけ、返答待ちが済んだ事を知らせる
  const user = (): { text?: string; promptId?: string } => {
    const text = str(p.prompt);
    const promptId = str(p.prompt_id);
    return { ...(text !== undefined ? { text } : {}), ...(promptId !== undefined ? { promptId } : {}) };
  };
  if (agentId) return [base === "working" ? { type: "awaiting-cleared", at, ...(name === "UserPromptSubmit" ? { user: user() } : {}) } : alive];
  if (name === "UserPromptSubmit") return [{ type: "turn-started", at, user: user() }];
  if (base === "working") return [{ type: "turn-started", at }];
  if (base === "idle") return [{ type: "idle", at }];
  return [];
}
