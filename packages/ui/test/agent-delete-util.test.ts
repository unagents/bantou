import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deleteCanPress, deleteConfirmLines, deleteDifferenceText } from "../api/agent-delete-util";
import type { AgentDeleteEstimate } from "../api/center";

const names = { agentName: (id: string) => ({ d: "claude" }[id] ?? id), modelLabel: (_a: string, m: string) => (m === "opus" ? "Opus" : m) };
const est = (o: Partial<AgentDeleteEstimate>): AgentDeleteEstimate => ({ agentId: "a2", movingCount: 0, deferredCount: 0, willBeUnassigned: false, newDefaultId: "d", newDefaultModelId: "opus", moves: [], ...o });

describe("deleteConfirmLines", () => {
  test("0 sessions", () => assert.deepEqual(deleteConfirmLines(est({}), names), ["使っているセッションはありません"]));
  test("moving", () => assert.deepEqual(deleteConfirmLines(est({ movingCount: 2 }), names), ["移行先: claude（モデル Opus）", "移るセッション: 2 件"]));
  test("running deferred", () => assert.ok((deleteConfirmLines(est({ movingCount: 1, deferredCount: 1 }), names)).includes("実行中で、後から移るセッション: 1 件（今の作業が終わってから移る）")));
  test("last one", () => {
    const l = deleteConfirmLines(est({ movingCount: 1, willBeUnassigned: true, newDefaultId: null, newDefaultModelId: null }), names);
    assert.ok(l.at(-1)!.includes("セッションは止まり、次にエージェントを追加するまで起動できません"));
    assert.equal(l.some((x) => x.startsWith("移行先") || x.startsWith("移るセッション")), false);
    assert.equal(l[0], "使っているセッション: 1 件");
  });
  test("last one with no sessions still warns", () => assert.equal((deleteConfirmLines(est({ willBeUnassigned: true, newDefaultId: null }), names)).length, 1));
});
test("differences", () => assert.ok((deleteDifferenceText(["数"])).includes("まだ外していません")));
test("press", () => {
  assert.equal(deleteCanPress("loading", false), false);
  assert.equal(deleteCanPress("error", false), false);
  assert.equal(deleteCanPress("ready", true), false);
  assert.equal(deleteCanPress("ready", false), true);
  assert.equal(deleteCanPress("legacy", false), true);
});

test("differences are told in plain sentences, not the center's wording", async () => {
  const { differenceText, deleteResultText } = await import("../api/agent-delete-util");
  assert.equal(differenceText("移す数が見積りと違う（見積り 2 → 実際 1）"), "確かめた時より 1 件少なく移りました");
  assert.equal(differenceText("移す数が見積りと違う（見積り 1 → 実際 3）"), "確かめた時より 2 件多く移りました");
  assert.equal(deleteResultText("a", { movedCount: 1, deferredCount: 1, differences: [], estimate: { willBeUnassigned: true } }), "「a」を外しました。使っていた 2 件のセッションは、次にエージェントを追加するまで起動できません");
  assert.equal(differenceText("謎"), "確かめた時から状況が変わっていました");
  assert.ok(!deleteResultText("a", { movedCount: 1, deferredCount: 0, differences: ["移す数が見積りと違う（見積り 2 → 実際 1）"] }).includes("見積り"));
});
