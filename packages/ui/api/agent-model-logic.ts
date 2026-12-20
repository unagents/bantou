/** The calculation of the agent/model choice parts (AgentModelSelect / AgentModelPicker), apart from the view so it can be unit-tested. */
import type { KindModels } from "./center";

export type ModelChoice = { id: string; label: string; disabled?: boolean; reason?: string | null };
export type PickerAgentLike = { id: string; defaultModelId?: string | null };
export type CurrentModel = { id: string | null | undefined; usable: boolean | null | undefined };

/** The saved value is not in the list (shown as it is, never replaced by another). */
export const isOrphan = (value: string | null | undefined, list: ModelChoice[]): boolean => !!value && !list.some((m) => m.id === value);

/** The select's items: the label carries the recommendation and the reason of a choice that cannot be picked. */
export function modelItems(list: ModelChoice[], recommended: string | null | undefined) {
  return list.map((m) => ({ label: `${m.label}${m.id === recommended ? "（推奨）" : ""}${m.disabled ? `（選べない: ${m.reason ?? "使えない"}）` : ""}`, value: m.id, disabled: !!m.disabled }));
}

/** The notice under the select (null: none). `viaModels`: plain list (session screens); otherwise the center's `kind`. */
export function modelNotice(o: { viaModels: boolean; available: boolean; value: string | null | undefined; list: ModelChoice[]; kind?: KindModels | null; current?: CurrentModel | null }): string | null {
  const c = o.current;
  if (c && o.kind?.catalogAvailable) {
    if (!c.id) return "既定のモデルが未定です。選び直してください";
    if (c.usable === false) return `今のモデル「${c.id}」は、いま選べるモデルの一覧にありません。選び直してください`;
  }
  if (o.viaModels && o.available && isOrphan(o.value, o.list)) return "このモデルは、いま選べるモデルの一覧にありません。選び直してください";
  return null;
}

/** Picking an agent: another agent starts with its own default model; the same agent keeps the chosen one. */
export function pickAgent(agents: PickerAgentLike[], current: { agentId: string | null; modelId: string | null }, next: string | null): { agentId: string | null; modelId: string | null } {
  if (next === current.agentId) return current;
  return { agentId: next, modelId: agents.find((a) => a.id === next)?.defaultModelId ?? null };
}
