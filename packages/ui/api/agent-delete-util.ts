/** The wording of the agent removal confirmation (pure; the screen and the unit test share it). */
import type { AgentDeleteEstimate } from "./center";

export type DeleteNames = { agentName: (id: string) => string; modelLabel: (agentId: string, modelId: string) => string };

/** Lines shown under 「X を外しますか」 for an estimate. */
export function deleteConfirmLines(est: AgentDeleteEstimate, names: DeleteNames): string[] {
  const lines: string[] = [];
  const total = est.movingCount + est.deferredCount;
  if (total === 0 && !est.willBeUnassigned) return ["使っているセッションはありません"];
  if (est.newDefaultId) {
    const to = names.agentName(est.newDefaultId);
    lines.push(`移行先: ${to}${est.newDefaultModelId ? `（モデル ${names.modelLabel(est.newDefaultId, est.newDefaultModelId)}）` : ""}`);
  }
  // no agent is left: nothing moves, the sessions stay without one
  if (est.willBeUnassigned) {
    if (total > 0) lines.push(`使っているセッション: ${total} 件`);
    lines.push("残りのエージェントが 0 件になります。セッションは止まり、次にエージェントを追加するまで起動できません");
    return lines;
  }
  if (est.movingCount > 0) lines.push(`移るセッション: ${est.movingCount} 件`);
  if (est.deferredCount > 0) lines.push(`実行中で、後から移るセッション: ${est.deferredCount} 件（今の作業が終わってから移る）`);
  return lines;
}

/**
 * One of the center's `differences` lines as a short sentence for the user (not the center's own wording).
 * "移す数が見積りと違う（見積り 2 → 実際 1）" -> "確かめた時より 1 件少なく移りました".
 */
export function differenceText(d: string): string {
  const m = /^(後から)?移す数が見積りと違う（見積り (\d+) → 実際 (\d+)）$/.exec(d);
  if (m) {
    const [, later, was, now] = m;
    const diff = Number(now) - Number(was);
    const what = later ? "終わってから移るセッションが" : "";
    if (diff < 0) return later ? `${what}確かめた時より ${-diff} 件少なくなりました` : `確かめた時より ${-diff} 件少なく移りました`;
    return later ? `${what}確かめた時より ${diff} 件多くなりました` : `確かめた時より ${diff} 件多く移りました`;
  }
  if (/^対象の session が変わった/.test(d)) return "確かめた後に、移すセッションが変わりました";
  if (/^実行中の数が変わった/.test(d)) return "確かめた後に、実行中のセッションの数が変わりました";
  if (/^移し先の既定が変わった/.test(d)) return "確かめた後に、移し先のエージェントが変わりました";
  if (/^移し先のモデルが変わった/.test(d)) return "確かめた後に、移し先のモデルが変わりました";
  if (/^未割当になるかが変わった/.test(d)) return "確かめた後に、エージェントが 0 件になるかどうかが変わりました";
  return "確かめた時から状況が変わっていました";
}

/** The note when the estimate changed between the estimate and the removal (nothing was removed). */
export const deleteDifferenceText = (differences: string[]): string =>
  `状況が変わったので、まだ外していません。もう一度確かめてください${differences.length ? `（${[...new Set(differences.map(differenceText))].join("、")}）` : ""}`;

/** The result line after the removal ran (the actual counts; the differences from the shown estimate are appended). */
export function deleteResultText(name: string, r: { movedCount: number; deferredCount: number; differences: string[]; estimate?: { willBeUnassigned: boolean } }): string {
  const parts = [`「${name}」を外しました`];
  const total = r.movedCount + r.deferredCount;
  if (r.estimate?.willBeUnassigned) return total > 0 ? `${parts[0]}。使っていた ${total} 件のセッションは、次にエージェントを追加するまで起動できません` : parts[0]!;
  if (r.movedCount > 0) parts.push(`${r.movedCount} 件のセッションを移しました`);
  if (r.deferredCount > 0) parts.push(`${r.deferredCount} 件は実行中なので、終わってから移ります`);
  return `${parts.join("。")}${r.differences.length ? `（${[...new Set(r.differences.map(differenceText))].join("、")}）` : ""}`;
}

export type DeletePhase = "loading" | "ready" | "legacy" | "error";
/** The remove button is pressable only when the estimate is known (or the center has none) and no request is in flight. */
export const deleteCanPress = (phase: DeletePhase, busy: boolean): boolean => !busy && (phase === "ready" || phase === "legacy");
