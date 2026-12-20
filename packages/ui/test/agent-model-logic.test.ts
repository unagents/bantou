import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isOrphan, modelItems, modelNotice, pickAgent } from "../api/agent-model-logic";

const list = [{ id: "opus", label: "Opus" }, { id: "old", label: "Old", disabled: true, reason: "終了" }];
describe("agent-model-logic", () => {
  test("a saved value that is not in the list is an orphan, and the notice says so", () => {
    assert.equal(isOrphan("gone", list), true);
    assert.equal(isOrphan("opus", list), false);
    assert.equal(isOrphan(null, list), false);
    assert.equal(modelNotice({ viaModels: true, available: true, value: "gone", list }), "このモデルは、いま選べるモデルの一覧にありません。選び直してください");
    assert.equal(modelNotice({ viaModels: true, available: true, value: "opus", list }), null);
  });
  test("changing the agent takes the new agent's default; the same agent keeps the choice", () => {
    const agents = [{ id: "a", defaultModelId: "m1" }, { id: "b", defaultModelId: "m2" }, { id: "c" }];
    assert.deepEqual(pickAgent(agents, { agentId: "a", modelId: "x" }, "b"), { agentId: "b", modelId: "m2" });
    assert.deepEqual(pickAgent(agents, { agentId: "a", modelId: "x" }, "a"), { agentId: "a", modelId: "x" });
    assert.deepEqual(pickAgent(agents, { agentId: "a", modelId: "x" }, "c"), { agentId: "c", modelId: null });
  });
  test("a null list (an older center) gives no notice and no items", () => {
    assert.deepEqual(modelItems([], null), []);
    assert.equal(modelNotice({ viaModels: true, available: false, value: "x", list: [] }), null);
  });
  test("items carry the recommendation and the reason", () => {
    assert.deepEqual(modelItems(list, "opus").map((i) => i.label), ["Opus（推奨）", "Old（選べない: 終了）"]);
  });
  test("the kind's saved model: undecided / not in the list", () => {
    const kind = { catalogAvailable: true } as never;
    assert.ok((modelNotice({ viaModels: false, available: true, value: null, list: [], kind, current: { id: null, usable: null } }))!.includes("未定"));
    assert.ok((modelNotice({ viaModels: false, available: true, value: "z", list: [], kind, current: { id: "z", usable: false } }))!.includes("「z」は、いま選べるモデルの一覧にありません"));
  });
});
