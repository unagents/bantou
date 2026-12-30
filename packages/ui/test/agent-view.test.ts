import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mCreateSession } from "../api/graphql-docs";
import { agentMarkText, agentMissing, agentTip, modelRefused, agentUnusable, commonNotes, instructionsRestartNote, showAgentPicker, supportsOutputStyle } from "../composables/agentView";
import type { CenterAgent } from "../api/sessions";

const caps = { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" };
const claude: CenterAgent = { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } };
const codex: CenterAgent = { id: "codex", label: "Codex", available: true, reason: null, capabilities: caps };

describe("agent view", () => {
  test("the picker shows only when there is a choice", () => {
    assert.equal(showAgentPicker([claude]), false);
    assert.equal(showAgentPicker([]), false);
    assert.equal(showAgentPicker([claude, codex]), true);
    assert.equal(showAgentPicker([claude, { ...codex, available: false, reason: "x", capabilities: null }]), true);
  });
  test("a center that returned neither agent nor capabilities (older) is usable and unmarked", () => {
    assert.equal(agentMarkText({}), null);
    assert.equal(agentMarkText({ agent: "claude", capabilities: claude.capabilities }), null);
    assert.equal(agentUnusable({ capabilities: null, lastError: "x" }), null);
    assert.equal(agentUnusable({ capabilities: undefined, lastError: null }), null);
  });
  test("an agent without capabilities is unusable, with the center's reason", () => {
    assert.equal(agentUnusable({ agent: "codex", capabilities: null, lastError: "no codex" }), "no codex");
    assert.equal(agentUnusable({ agent: "codex", capabilities: null, lastError: null }), "この center では使えないエージェント");
    assert.equal(agentUnusable({ agent: "codex", capabilities: caps, lastError: null }), null);
    assert.equal(agentMarkText({ agent: "codex", capabilities: caps }), "Codex");
    assert.equal(agentMarkText({ agent: "codex", capabilities: null }), "Codex");
  });
  test("the tooltip tells when background runs cannot be counted", () => {
    assert.ok(agentTip({ agent: "codex", capabilities: caps }).includes("裏の作業の数は分かりません"));
    assert.equal(agentTip({ agent: "claude", capabilities: claude.capabilities }), "エージェント: Claude");
  });
  test("output style follows the capability, not the name", () => {
    assert.equal(supportsOutputStyle(claude.capabilities?.outputStyle), true);
    assert.equal(supportsOutputStyle(codex.capabilities?.outputStyle), false);
    assert.equal(supportsOutputStyle(undefined), true);
    assert.equal(supportsOutputStyle(true), true);
  });
  test("an agent that has an output style gets no note", () => {
    const third: CenterAgent = { ...codex, id: "third", label: "Third", capabilities: { ...caps, outputStyle: true } };
    assert.equal(commonNotes([claude, third]).outputStyle, null);
  });
  test("center-wide notes: none for claude only", () => {
    assert.deepEqual(commonNotes([claude]), { outputStyle: null, instructions: null });
    assert.deepEqual(commonNotes([claude, codex]), {
      outputStyle: "Codex の session では使えません",
      instructions: "Codex の session は、変えた内容が次の新しい会話から効きます",
    });
  });
  test("#94: JAI on a center that reads the instructions on every start gets the restart note; an older center's JAI stays frozen", () => {
    const jaiNew: CenterAgent = { id: "jai", label: "JAI", available: true, reason: null, capabilities: { ...caps, label: "JAI", instructions: "every-launch" } };
    const jaiOld: CenterAgent = { ...jaiNew, capabilities: { ...caps, label: "JAI" } };
    assert.equal(instructionsRestartNote({ id: "jai", instructions: "every-launch" }), "次回起動から適用。再起動で今の会話に反映");
    assert.equal(instructionsRestartNote({ id: "jai", instructions: "frozen-at-conversation-start" }), null);
    assert.equal(instructionsRestartNote({ id: "jai" }), null);
    // claude / codex: unchanged
    assert.equal(instructionsRestartNote({ id: "claude", instructions: "every-launch" }), null);
    assert.equal(instructionsRestartNote({ id: "codex", instructions: "frozen-at-conversation-start" }), null);
    assert.equal(instructionsRestartNote(null), null);
    assert.equal(commonNotes([claude, jaiNew]).instructions, null);
    assert.equal(commonNotes([claude, jaiOld]).instructions, "JAI の session は、変えた内容が次の新しい会話から効きます");
    assert.equal(commonNotes([claude, codex, jaiNew]).instructions, "Codex の session は、変えた内容が次の新しい会話から効きます");
  });
  test("createSession names the agent argument only when asked", () => {
    assert.ok(!mCreateSession().includes("agent:"));
    assert.ok(mCreateSession(undefined, true).includes("$agent: String"));
    assert.ok(mCreateSession(undefined, true).includes("agent: $agent"));
  });
});

describe("W54: the session's agent cannot be found", () => {
  const reason = "agent「a-gone1」が見つからない。session の設定で agent を選び直す";
  test("an error session whose named agent is missing shows the center's reason (without 起動失敗:)", () => {
    assert.equal(agentMissing({ state: "error", lastError: `起動失敗: ${reason}`, agent: "claude", agentId: "a-gone1" }), reason);
  });
  test("other cases are not that", () => {
    assert.equal(agentMissing(undefined), null);
    assert.equal(agentMissing({ state: "connected", lastError: `起動失敗: ${reason}`, agent: "claude", agentId: "a-gone1" }), null);
    assert.equal(agentMissing({ state: "error", lastError: "起動失敗: 別の理由", agent: "claude", agentId: "a-gone1" }), null);
    assert.equal(agentMissing({ state: "error", lastError: `起動失敗: ${reason}`, agent: "claude", agentId: "claude" }), reason); // 0.1.111: every agent can be removed
    assert.equal(agentMissing({ state: "error", lastError: `起動失敗: ${reason}`, agent: "claude" }), null);
    // 0.1.111: the record has no agent left (the center's AGENT_UNDECIDED_REASON)
    const undecided = "この session のエージェントが無い。session の設定で選び直す";
    assert.equal(agentMissing({ state: "error", lastError: `起動失敗: ${undecided}`, agent: "claude", agentId: "claude" }), undecided);
  });
});

describe("the session the center refused to start for its model", () => {
  const reason = "モデル m は今の claude の一覧に無いので起動しない。session の設定でモデルを選び直す";
  test("shows the center's reason without 起動失敗:", () => {
    assert.equal(modelRefused({ state: "error", lastError: `起動失敗: ${reason}` }), reason);
    assert.equal(modelRefused({ state: "error", lastError: reason }), reason);
  });
  test("other cases are not that", () => {
    assert.equal(modelRefused(undefined), null);
    assert.equal(modelRefused({ state: "connected", lastError: reason }), null);
    assert.equal(modelRefused({ state: "error", lastError: "起動失敗: 別の理由" }), null);
  });
});
