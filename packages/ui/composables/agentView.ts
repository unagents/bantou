// What the screens show of a session's agent (claude, codex, …). Pure (no Nuxt import), tested on its own.
import type { CenterAgent } from "../api/sessions";
import type { Session, SessionCapabilities } from "../types";

export const DEFAULT_AGENT = "claude";

/** The agent of a row (absent = claude). */
export const agentOf = (s: Pick<Session, "agent"> | undefined): string => s?.agent ?? DEFAULT_AGENT;

/** The picker is shown only when the center knows an agent besides claude (an older center and a center with claude only: the dialog stays as it was). */
export const showAgentPicker = (agents: CenterAgent[]): boolean => agents.some((a) => a.id !== DEFAULT_AGENT);

/**
 * Why the session cannot be used (null: it can). A session of an agent this center cannot run has no `capabilities`
 * (the center's `lastError` has the reason). claude is always usable: its `capabilities` are also null on an older center.
 */
export function agentUnusable(s: Pick<Session, "agent" | "capabilities" | "lastError"> | undefined): string | null {
  if (!s || agentOf(s) === DEFAULT_AGENT || s.capabilities) return null;
  return s.lastError || "この center では使えないエージェント";
}

/** The name to show for an agent: the center's label, else the id. */
export const agentName = (s: Pick<Session, "agent" | "capabilities"> | undefined): string => s?.capabilities?.label ?? agentOf(s);

/** The agent has no output style (only claude does). */
export const supportsOutputStyle = (agent: string): boolean => agent === DEFAULT_AGENT;

/** The short text next to the agent's mark; claude alone is not marked (a screen of claude sessions stays quiet). */
export const agentMarkText = (s: Pick<Session, "agent" | "capabilities"> | undefined): string | null =>
  agentOf(s) === DEFAULT_AGENT ? null : agentName(s);

export const FROZEN = "frozen-at-conversation-start";
export const FROZEN_NOTE = "変えた内容は、次の新しい会話から効きます";

/** Notes for the center-wide settings: which agents a setting does not reach (empty when the center has claude only). */
export function commonNotes(agents: CenterAgent[]): { outputStyle: string | null; instructions: string | null } {
  const others = agents.filter((a) => a.id !== DEFAULT_AGENT);
  const frozen = others.filter((a) => a.capabilities?.instructions === FROZEN);
  const names = (l: CenterAgent[]) => l.map((a) => a.label).join("・");
  return {
    outputStyle: others.length ? `${names(others)} の session では使えません` : null,
    instructions: frozen.length ? `${names(frozen)} の session は、変えた内容が次の新しい会話から効きます` : null,
  };
}

/** The tooltip of the agent mark. */
export function agentTip(s: Pick<Session, "agent" | "capabilities">): string {
  const base = `エージェント: ${agentName(s)}`;
  return s.capabilities && !s.capabilities.backgroundCount ? `${base}（裏の作業の数は分かりません）` : base;
}

export type { SessionCapabilities };
