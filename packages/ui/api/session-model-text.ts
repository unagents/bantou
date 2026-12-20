// What the user reads when the center refuses a session's model (`extensions.agentCode` of createSession / setSessionModel).
const REFUSAL: Record<string, string> = {
  unknown_model: "そのモデルは、いま選べるモデルの一覧にありません。選び直してください",
  wrong_plugin: "そのモデルは、このエージェントでは使えません。選び直してください",
  unknown_agent: "そのエージェントはありません（外された可能性があります）。選び直してください",
};

/** The short Japanese text for a refused create / model change. Not the center's own raw message. */
export function createRefusalText(e: unknown): string {
  const c = (e as { agentCode?: string } | null)?.agentCode;
  if (c && REFUSAL[c]) return REFUSAL[c]!;
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error:\s*/, "").replace(/^.*?OPERATION_FAILED:?\s*/, "");
}

/** The model line of a session's settings: the display name, and whose choice it is. null: the center did not tell (older). */
export function sessionModelLine(s: { modelId?: string | null; modelLabel?: string | null; modelListed?: boolean | null; modelSource?: "OVERRIDE" | "DEFAULT" | null }): { text: string; unlisted: boolean } | null {
  if (s.modelSource === undefined || s.modelSource === null || !s.modelId) return null;
  const name = s.modelLabel || s.modelId;
  const who = s.modelSource === "OVERRIDE" ? "このセッションだけの指定" : "既定";
  return s.modelListed === false ? { text: `${name}（${who}）。今は選べません`, unlisted: true } : { text: `${name}（${who}）`, unlisted: false };
}

/** The notice for an automatic move by an agent's removal. */
export const agentDeletedNotice = (name: string, newAgent: string, model: string | null): string =>
  `エージェントを外したので、${name} のエージェントを ${newAgent}${model ? `（${model}）` : ""}に替えました`;
