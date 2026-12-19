// The pure helpers of a session's extra instructions per agent (the session settings' `agentInstructions`: agent id → text).
// The requests are in `agent-instructions.ts`.

/** Max length (chars) of one agent's text (same limit as the center's `instructions`). */
export const AGENT_INSTRUCTIONS_MAX = 16_000;

/** The map the center returned: agent id → text. Anything else (not an object, a blank id, a non-string or blank text) is dropped. */
export function agentInstructionsMap(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [id, text] of Object.entries(raw)) if (id !== "" && typeof text === "string" && text !== "") out[id] = text;
  return out;
}

/** The update body for one agent's text: a blank text is `null` (the center removes that agent's text; the others stay). */
export const agentInstructionsPatch = (agentId: string, text: string): { agentInstructions: Record<string, string | null> } => ({
  agentInstructions: { [agentId]: text.trim() ? text : null },
});

/** Problem with the text, or null. */
export const agentInstructionsError = (text: string): string | null =>
  [...text].length > AGENT_INSTRUCTIONS_MAX ? `エージェントの追加指示は ${AGENT_INSTRUCTIONS_MAX} 文字以内` : null;
