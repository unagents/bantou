// What the screens show of a session's agent (claude, codex, …). Pure (no Nuxt import), tested on its own.
import { shallowReactive } from "vue";
import type { CenterAgent } from "../api/sessions";
import type { Session, SessionCapabilities } from "../types";

export const DEFAULT_AGENT = "claude";

/** The agent of a row (absent = claude). */
export const agentOf = (s: Pick<Session, "agent"> | undefined): string => s?.agent ?? DEFAULT_AGENT;

/** The picker is shown only when there is a choice (an older center and a center with one agent: the dialog stays as it was). */
export const showAgentPicker = (agents: CenterAgent[]): boolean => agents.length > 1;

/**
 * Why the session cannot be used (null: it can). A center that returned `agent` but no `capabilities` cannot run that agent
 * (its `lastError` has the reason). A center that returned neither is older than the agent adapters: the session is usable.
 */
export function agentUnusable(s: Pick<Session, "agent" | "capabilities" | "lastError"> | undefined): string | null {
  if (!s || s.agent === undefined || s.capabilities) return null;
  return s.lastError || "この center では使えないエージェント";
}

/**
 * W54: the session's named agent cannot be found (removed, or agents.json is broken): the center keeps the session in `error`
 * without starting it, and its `lastError` says why ("…session の設定で agent を選び直す"). The reason without "起動失敗: ";
 * null = not that case. Picking another agent in the session's settings clears it. 0.1.111: "claude" / "codex" can be removed too.
 */
export function agentMissing(s: Pick<Session, "state" | "lastError" | "agent" | "agentId"> | undefined): string | null {
  if (!s || s.state !== "error" || !s.lastError || !s.agentId) return null;
  // the center says 「session の設定で agent を選び直す」, or (0.1.111, a session whose agent was removed) 「…session の設定で選び直す」
  if (!/session の設定で(?: agent を)?選び直す/.test(s.lastError)) return null;
  return s.lastError.replace(/^起動失敗:\s*/, "");
}

const capitalize = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

/** The name to show for an agent: the center's label, else the id. */
export const agentName = (s: Pick<Session, "agent" | "capabilities"> | undefined): string => s?.capabilities?.label ?? capitalize(agentOf(s));

type AgentIdent = { agent?: string | null; agentId?: string | null; agentName?: string | null };

/**
 * W58: the name of the session's named agent, or null for the kind's default agent. The center returns `agentId` and
 * `agentName` even for the default agent (both the kind's id, "claude" / "codex"): that one is shown by the kind's label.
 * The one place that tells the two apart (the board, the headers, the titles, the session's settings).
 */
/** U1 (A.13-5): how many agent rows the center lists (set by the screens that read the list). With 2 or more, every row is named. */
export const namedAgentCount = shallowReactive({ value: 0, empty: false });
/** `empty`: the center answered with 0 rows (not: still reading, an old center, a failed read). */
export const setNamedAgentCount = (n: number, answered = true): void => {
  namedAgentCount.value = n;
  namedAgentCount.empty = answered && n === 0;
};

export function namedAgentOf(s: AgentIdent | undefined): string | null {
  if (!s?.agentName) return null;
  const kind = s.agent ?? DEFAULT_AGENT;
  if (namedAgentCount.value >= 2) return s.agentName;
  if (s.agentName === kind || (s.agentId != null && s.agentId === kind)) return null;
  return s.agentName;
}

/** W58: the agent's name as shown: a named agent's name, else the kind's label ("Claude", "Codex"). */
export const agentDisplayName = (s: (Pick<Session, "agent" | "capabilities"> & AgentIdent) | undefined): string => namedAgentOf(s) ?? agentName(s);

/** The output style can be used unless the agent's capabilities say it cannot (unknown capabilities: usable). */
export const supportsOutputStyle = (outputStyle: boolean | undefined): boolean => outputStyle !== false;

/** The short text next to the agent's mark; the default agent alone is not marked (a screen of claude sessions stays quiet). */
export const agentMarkText = (s: (Pick<Session, "agent" | "capabilities"> & AgentIdent) | undefined): string | null =>
  namedAgentCount.value >= 2 && namedAgentOf(s) ? namedAgentOf(s) : agentOf(s) === DEFAULT_AGENT ? null : agentName(s);

export const FROZEN = "frozen-at-conversation-start";
export const FROZEN_NOTE = "変えた内容は、次の新しい会話から効きます";

/** Notes for the center-wide settings: which agents a setting does not reach (empty when the center has claude only). */
export function commonNotes(agents: CenterAgent[]): { outputStyle: string | null; instructions: string | null } {
  const noStyle = agents.filter((a) => a.capabilities?.outputStyle === false);
  const frozen = agents.filter((a) => a.capabilities?.instructions === FROZEN);
  const names = (l: CenterAgent[]) => l.map((a) => a.label).join("・");
  return {
    outputStyle: noStyle.length ? `${names(noStyle)} の session では使えません` : null,
    instructions: frozen.length ? `${names(frozen)} の session は、変えた内容が次の新しい会話から効きます` : null,
  };
}

/** The tooltip of the agent mark. */
export function agentTip(s: Pick<Session, "agent" | "capabilities">): string {
  const base = `エージェント: ${agentName(s)}`;
  return s.capabilities && !s.capabilities.backgroundCount ? `${base}（裏の作業の数は分かりません）` : base;
}

export type { SessionCapabilities };

/** W33: the model of a session as shown (null / absent = the agent's default). W38: `effective` = the model the launch really uses, shown in brackets when known. */
export const modelLabel = (model: string | null | undefined, effective?: string | null): string => (model ? model : effective ? `既定（${effective}）` : "既定");

/** W38: what "既定" means for that agent (claude: the center's common model setting, else claude's own default; codex: codex's own default). */
export const modelDefaultNote = (agent: string): string =>
  agent === DEFAULT_AGENT ? "未設定なら center 共通の model 設定、それも無ければ claude の既定" : `未設定なら ${agent} の既定`;

/** W33: the full text of the agent + model mark (its title). `model` absent = an older center that does not tell the model. */
export function sessionModelTip(s: Pick<Session, "agent" | "capabilities" | "model" | "effectiveModel"> & AgentIdent): string {
  // R22: a named agent's name (in full: the mark may cut it), with the kind when it differs
  const kind = agentName(s);
  const named = namedAgentOf(s);
  const base = `エージェント: ${named && named.toLowerCase() !== kind.toLowerCase() ? `${named}（${kind}）` : kind}`;
  if (s.model === undefined) return base;
  if (s.model) return `${base} / model: ${s.model}`;
  const used = s.effectiveModel ? `（今使う model: ${s.effectiveModel}）` : "";
  return `${base} / model: 既定${used}。${modelDefaultNote(agentOf(s))}`;
}

/**
 * W33: an example of the model name for the input's help (the shape of that agent's names). `example` = the center's
 * `capabilities.modelExample`; a center that does not tell it (older) gets the texts below.
 */
export const modelExample = (agent: string, example?: string | null): string =>
  example ? `例: ${example}` : agent === "codex" ? "例: gpt-5-codex、gpt-5" : agent === DEFAULT_AGENT ? "例: opus、sonnet、claude-sonnet-4-5" : "例: その agent の model の名前";
