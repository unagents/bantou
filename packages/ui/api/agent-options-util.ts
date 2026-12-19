// The pure part of the per-agent setting items (types and helpers). No transport import here, so tests can load it alone
// (`agent-options.ts` has the requests).

/** One setting item of an agent kind. `choices: null` = no list of values (a free text input). */
export interface AgentOptionSpec {
  key: string;
  label: string;
  /** `text` | `select` */
  kind: string;
  choices: { value: string; label: string }[] | null;
  help: string | null;
  /** `next-launch` | `live` */
  applies: string;
}

export interface AgentOptionValue {
  key: string;
  value: string;
}

/** The items the settings dialog draws for an agent kind: everything but the model (it has its own field). Pure. */
export function extraOptionsOf(all: { id: string; options: AgentOptionSpec[] }[], kind: string): AgentOptionSpec[] {
  return (all.find((a) => a.id === kind)?.options ?? []).filter((o) => o.key !== "model");
}

/** The saved values as a key → value map (an item without a value is absent). Pure. */
export function optionValueMap(values: AgentOptionValue[] | null | undefined): Record<string, string> {
  return Object.fromEntries((values ?? []).map((v) => [v.key, v.value]));
}
