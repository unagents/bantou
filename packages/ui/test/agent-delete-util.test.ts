import { describe, expect, test } from "bun:test";
import { deleteCanPress, deleteConfirmLines, deleteDifferenceText } from "../api/agent-delete-util";
import type { AgentDeleteEstimate } from "../api/center";

const names = { agentName: (id: string) => ({ d: "claude" }[id] ?? id), modelLabel: (_a: string, m: string) => (m === "opus" ? "Opus" : m) };
const est = (o: Partial<AgentDeleteEstimate>): AgentDeleteEstimate => ({ agentId: "a2", movingCount: 0, deferredCount: 0, willBeUnassigned: false, newDefaultId: "d", newDefaultModelId: "opus", moves: [], ...o });

describe("deleteConfirmLines", () => {
  test("0 sessions", () => expect(deleteConfirmLines(est({}), names)).toEqual(["使っているセッションは在りません"]));
  test("moving", () => expect(deleteConfirmLines(est({ movingCount: 2 }), names)).toEqual(["移行先: claude（モデル Opus）", "移るセッション: 2 件"]));
  test("running deferred", () => expect(deleteConfirmLines(est({ movingCount: 1, deferredCount: 1 }), names)).toContain("実行中で、後から移るセッション: 1 件（今の作業が終わってから移る）"));
  test("last one", () => {
    const l = deleteConfirmLines(est({ movingCount: 1, willBeUnassigned: true, newDefaultId: null, newDefaultModelId: null }), names);
    expect(l.at(-1)).toContain("セッションは止まり、次にエージェントを追加するまで起動できません");
    expect(l.some((x) => x.startsWith("移行先"))).toBe(false);
  });
  test("last one with no sessions still warns", () => expect(deleteConfirmLines(est({ willBeUnassigned: true, newDefaultId: null }), names)).toHaveLength(1));
});
test("differences", () => expect(deleteDifferenceText(["数"])).toContain("まだ外していません"));
test("press", () => {
  expect(deleteCanPress("loading", false)).toBe(false);
  expect(deleteCanPress("error", false)).toBe(false);
  expect(deleteCanPress("ready", true)).toBe(false);
  expect(deleteCanPress("ready", false)).toBe(true);
  expect(deleteCanPress("legacy", false)).toBe(true);
});
