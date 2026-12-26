/**
 * Issue #135: session の作成で Kuroco を明示して選んだ時の、登録 agent 名・model の key の解決（純関数）。
 * 選択の正本は明示の登録 agent 名と model の key。種類（kind）・agentId・plugin の id・model の value からは推測しない。
 * 選択が無い（undefined）= 採用していない（今の道のまま）。選択が在って解決できない = 断る（旧い道へは落とさない）。
 */

/** sessions.create に足す、Kuroco を選んだことを明示する欄の形。 */
export interface KurocoSelection {
  /** Kuroco に登録された agent 名（完全一致）。 */
  agent: string;
  /** その agent の model の key。省略時はその agent の defaultModel。 */
  modelKey?: string;
}

/** 登録済みの agent の 1 件（plugin-catalog-distribution の registeredAgents() の要素と同じ形）。 */
export interface RegisteredKurocoAgent {
  agentName: string;
  models: readonly { key: string; value: unknown }[];
  defaultModel: string;
}

export type KurocoSelectionResult = { ok: true; agent: string; modelKey: string } | { ok: false; error: string };

export function resolveKurocoSelection(selection: KurocoSelection | undefined, registered: readonly RegisteredKurocoAgent[]): KurocoSelectionResult | undefined {
  if (selection === undefined) return undefined;
  const name = selection.agent;
  if (typeof name !== "string" || name === "") return { ok: false, error: "Kuroco の agent 名が空" };
  const hits = registered.filter((a) => a.agentName === name);
  if (hits.length === 0) return { ok: false, error: `Kuroco に登録されていない agent: ${name}` };
  if (hits.length > 1) return { ok: false, error: `Kuroco の登録に同じ agent 名が複数在る: ${name}` };
  const a = hits[0]!;
  if (selection.modelKey !== undefined && (typeof selection.modelKey !== "string" || selection.modelKey === "")) return { ok: false, error: `model の key が空（agent ${name}）` };
  const key = selection.modelKey ?? a.defaultModel;
  if (typeof key !== "string" || key === "") return { ok: false, error: `agent ${name} に既定の model が無い` };
  if (!a.models.some((m) => m.key === key)) return { ok: false, error: selection.modelKey !== undefined ? `agent ${name} に無い model の key: ${key}` : `agent ${name} の既定の model（${key}）が model の一覧に無い` };
  return { ok: true, agent: a.agentName, modelKey: key };
}

/**
 * 登録一覧を返す関数を受けて、sessions の conversation.kurocoChoice に渡す関数を作る（Issue #135）。
 * 一覧は起動のたびに引く（写しを持たない）。一覧の出どころは呼ぶ側が渡す（ここは SDK・台帳を読まない）。
 */
export function kurocoChoiceFrom(registered: () => readonly RegisteredKurocoAgent[]): (session: { kuroco?: KurocoSelection }) => KurocoSelectionResult | undefined {
  return (session) => (session.kuroco === undefined ? undefined : resolveKurocoSelection(session.kuroco, registered()));
}
