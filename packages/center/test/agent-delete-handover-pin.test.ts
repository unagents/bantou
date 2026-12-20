/**
 * #13 AP13-15: 起動の固定（pinModel）と引き継ぎの「利用者が選んだか」の比べ。
 * 計画の時の行（file = 固定の前）と手元の行（固定の後）が食い違っても、利用者が何もしていなければ移し先の既定になる。利用者が選んだ時だけ、同じ種類なら残る。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRow, moveRow, heldOf, modelKey, type Move, type SessionRow } from "../src/agent-delete-handover.js";
import { pinStoredModel } from "../src/session-model.js";

const OLD_DEF = { agentId: "a-2", kind: "claude" };
const mkTo = (kind: string) => ({ agentId: "a-1", kind, name: "a-1", createdAt: "t", home: "own", method: null, color: "indigo", defaultModelId: kind === "claude" ? "opus" : "gpt-5.4" }) as never;
/** 公開版の形の記録（一覧に無い値・[1m] つき・model 無し・agentId 無し）。 */
const SHAPES: Record<string, SessionRow> = {
  一覧に無い値: { name: "s", agentId: "a-2", modelId: "sonnet", agentConfig: { model: "claude-sonnet-4-20250514" } },
  "[1m] つき": { name: "s", agentId: "a-2", modelId: "opus", agentConfig: { model: "opus[1m]" } },
  値だけ一覧に在る: { name: "s", agentId: "a-2", agentConfig: { model: "haiku" } },
  "model 無し": { name: "s", agentId: "a-2" },
  "id の無い値（一覧に無い）": { name: "s", agentId: "a-2", agentConfig: { model: "claude-3-old" } },
};
// 起動の固定: 手元の行は固定の後。定義の既定への解決（model 無し）は定義に依るので、ここでは公開版の正規化だけ（sessions の pinModel と同じ関数）。
const pinned = (r: SessionRow): SessionRow => { const c = structuredClone(r); pinStoredModel("claude", c as never); return c; };
const OPS: Record<string, (r: SessionRow) => SessionRow | null> = {
  何もしない: () => null,
  一覧の値を選ぶ: (r) => ({ ...r, modelId: "haiku", modelOverride: true, agentConfig: { ...(r.agentConfig as object), model: "haiku" } }),
  // 設定の変更は、起動の固定を済ませた形（setModel が書く形）に印を付ける
  一覧に無い今の値のまま設定だけ替える: (r0) => { const r = pinned(r0); return { ...r, modelOverride: true as const, agentConfig: { ...(r.agentConfig as object), model: (r.agentConfig as { model?: string } | undefined)?.model ?? "claude-3-old", other: 1 } }; },
  既定に戻す: (r) => { const n = { ...r, modelId: "sonnet", agentConfig: { ...(r.agentConfig as object), model: "sonnet" } } as SessionRow; delete n.modelOverride; return n; },
};
// 時機: 計画の時の行 = file の行（固定の前）。手元の行 = 固定の前 / 後。
for (const [shape, file] of Object.entries(SHAPES)) for (const [op, act] of Object.entries(OPS)) for (const to of ["claude", "codex"]) {
  for (const when of ["固定の前に適用", "固定の保存が済む前に適用", "固定の後に適用", "固定が済んでから計画", "起動の組み立て中", "center を起こし直して続き"] as const) {
    test(`引き継ぎの後のモデル: ${shape} × ${op} → ${to} × ${when}`, () => {
      const planRow = when === "固定が済んでから計画" ? pinned(file) : file;
      const m: Move = { name: "s", held: heldOf(planRow), from: OLD_DEF, to: mkTo(to), at: "t", model: modelKey(planRow) };
      let hand: SessionRow = when === "固定の前に適用" || when === "center を起こし直して続き" ? file : pinned(file);
      if (op !== "何もしない") hand = act(hand)!;
      const next = moveRow(hand, m);
      assert.ok(next, "動く");
      // 利用者が実際にモデルを替えた（固定した後の計画の行と、有効なモデルが違う）時だけ、同じ種類で残る
      const eff = (r: SessionRow): string => (r.modelOverride === true ? JSON.stringify([r.modelId ?? null, (r.agentConfig as { model?: string } | undefined)?.model ?? null]) : "default");
      const keep = op !== "何もしない" && to === "claude" && eff(pinned(file)) !== eff(hand);
      if (keep) assert.equal(modelKey(next), modelKey(hand), "利用者が選んだ値が残る");
      else {
        assert.equal(next.modelId, to === "claude" ? "opus" : "gpt-5.4", "移し先の既定");
        assert.equal(next.modelOverride, undefined, "印は無い");
        assert.equal((next.agentConfig as { model?: string }).model, to === "claude" ? "opus" : "gpt-5.4", "起動の値は既定");
      }
      assert.deepEqual(migrateRow(planRow, OLD_DEF, null, "t").agentId, "a-2");
    });
  }
}
