// Pure parts of "add a registered Kuroco agent" in the add-agent screen (#237; parent #83). No import of the app, so a test can load it.
// The flow: pick a registered agent → a name and a model → the auth gate of #143 (`confirmAfterKurocoAuth`) → the center's save of
// #238 (`createKurocoAgent`, which has its own auth gate). This screen has no login form and sends no credential.
// The built-in kinds (claude / codex / jai) keep their own flow (the row first, then the login): nothing here touches it.
import type { RegisteredAgent } from "./agent-plugin-util";
import { confirmAfterKurocoAuth, kurocoAuthAppUnavailable, kurocoAuthRefusalText, type KurocoAuthAppOutcome, type KurocoAuthGateRefusal, type KurocoAuthState, type KurocoAuthView } from "./kuroco-auth-gate";

export const KUROCO_SAVED_AGENT_FIELDS = "id name agentName modelKey createdAt";
export const KUROCO_AGENTS_QUERY = `query KurocoAgents { kurocoAgents { ${KUROCO_SAVED_AGENT_FIELDS} } }`;
export const CREATE_KUROCO_AGENT_MUTATION = `mutation CreateKurocoAgent($name: String!, $agentName: String!, $modelKey: String) { createKurocoAgent(name: $name, agentName: $agentName, modelKey: $modelKey) { ${KUROCO_SAVED_AGENT_FIELDS} } }`;
export const REMOVE_KUROCO_AGENT_MUTATION = `mutation RemoveKurocoAgent($id: String!) { removeKurocoAgent(id: $id) }`;

/** A saved Kuroco agent (the center's `KurocoSavedAgent`). `modelKey` null: the agent's default model at launch. */
export interface KurocoSavedAgent { id: string; name: string; agentName: string; modelKey: string | null; createdAt: string }

/** A registered Kuroco agent offered in the add-agent screen. */
export interface KurocoCandidate {
  agentName: string;
  /** The model keys to choose from (`id` is the key the center saves; `label` is what the list shows). */
  models: { id: string; label: string }[];
  /** The agent's default model key; null when it has none in its list (the add is then refused by the center). */
  defaultModelId: string | null;
}

/**
 * The candidates, by name. Empty when the center cannot tell the registered agents (`null`: an older center, or no Kuroco port):
 * the screen then stays as it was.
 */
export function kurocoCandidates(registered: readonly RegisteredAgent[] | null | undefined): KurocoCandidate[] {
  if (!registered) return [];
  return registered
    .filter((a) => typeof a.agentName === "string" && a.agentName.length > 0)
    .map((a) => ({ agentName: a.agentName, models: a.models.map((m) => ({ id: m.id, label: m.label })), defaultModelId: a.models.some((m) => m.id === a.defaultModelId) ? a.defaultModelId : null }))
    .sort((x, y) => (x.agentName < y.agentName ? -1 : x.agentName > y.agentName ? 1 : 0));
}

/** A name no row has: the agent's own (cut to the 40 characters a name may have), else `name-2`, `name-3`… */
export function kurocoFreeName(agentName: string, existing: readonly string[]): string {
  const base = [...agentName.replace(/[/\\]/g, "-").trim()].slice(0, 36).join("") || "agent";
  if (!existing.includes(base)) return base;
  for (let i = 2; ; i++) if (!existing.includes(`${base}-${i}`)) return `${base}-${i}`;
}

export type KurocoAuthTone = "ok" | "needed" | "blocked";

/** The line under the name for the picked agent: what its auth state means for the add. `needed`: auth comes first (whether this screen can show the auth App is the Host's business, so the line does not promise it). `blocked`: it cannot be added now. */
export function kurocoAuthLine(view: KurocoAuthView): { tone: KurocoAuthTone; text: string } {
  const detail = view.detail ? `（${view.detail}）` : "";
  const s: KurocoAuthState = view.state;
  switch (s) {
    case "NOT_REQUIRED": return { tone: "ok", text: "認証は要りません" };
    case "AUTHENTICATED": return { tone: "ok", text: `認証済みです${view.expiresAt ? `（期限 ${view.expiresAt}）` : ""}` };
    case "UNCONFIGURED": return { tone: "needed", text: `認証が済んでいません。追加には認証が要ります${detail}` };
    case "EXPIRED": return { tone: "needed", text: `認証の期限が切れています。追加には認証のやり直しが要ります${detail}` };
    case "INVALID": return { tone: "needed", text: `認証が無効です。追加には認証のやり直しが要ります${detail}` };
    case "UNSUPPORTED": return { tone: "blocked", text: kurocoAuthRefusalText("unsupported") };
    case "UNKNOWN_AGENT": return { tone: "blocked", text: kurocoAuthRefusalText("unknown-agent") };
    case "BAD_CONTRACT": return { tone: "blocked", text: kurocoAuthRefusalText("bad-contract") };
    case "STATUS_FAILED": return { tone: "blocked", text: kurocoAuthRefusalText("status-failed") };
  }
}

/** What the add needs from outside: the center's read and save, and the Host's "show the auth App" (absent: the Host cannot show it). */
export interface KurocoAddDeps {
  readAuth(agentName: string): Promise<KurocoAuthView>;
  create(name: string, agentName: string, modelKey: string | null): Promise<KurocoSavedAgent>;
  showAuthApp?(view: KurocoAuthView): Promise<KurocoAuthAppOutcome>;
}

export type KurocoAddResult =
  | { ok: true; agent: KurocoSavedAgent; authShown: boolean }
  /** No row was made. `reason`: the gate's refusal, or `save-failed` (the center refused the save, or the call failed). */
  | { ok: false; reason: KurocoAuthGateRefusal | "save-failed"; text: string; authShown: boolean };

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

/**
 * Add a registered Kuroco agent: the gate first (the auth screen when needed), the save last. A refusal leaves no row.
 * Never throws: a failed read or save comes back as a refusal with a line for the screen. The center's own refusal text is
 * shown as it is (it is fixed text: a name in use, a model the agent does not have, or its auth gate).
 */
export async function addKurocoAgent(deps: KurocoAddDeps, input: { name: string; agentName: string; modelKey: string | null }): Promise<KurocoAddResult> {
  let saveError: unknown;
  let saved = false;
  let shown = false;
  const show = deps.showAuthApp ?? kurocoAuthAppUnavailable;
  try {
    const r = await confirmAfterKurocoAuth<KurocoSavedAgent>({
      read: () => deps.readAuth(input.agentName),
      showAuthApp: async (v) => { const o = await show(v); shown = o !== "unavailable"; return o; },
      confirm: async () => {
        try { const a = await deps.create(input.name, input.agentName, input.modelKey); saved = true; return a; } catch (e) { saveError = e ?? new Error("save failed"); throw e; }
      },
    });
    if (r.ok) return { ok: true, agent: r.value, authShown: r.authShown };
    return { ok: false, reason: r.reason, text: kurocoAuthRefusalText(r.reason), authShown: r.authShown };
  } catch (e) {
    if (saveError !== undefined && !saved) return { ok: false, reason: "save-failed", text: messageOf(saveError) || "追加できませんでした", authShown: shown };
    return { ok: false, reason: "status-failed", text: `${kurocoAuthRefusalText("status-failed")}（${messageOf(e)}）`, authShown: shown };
  }
}
