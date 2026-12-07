import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mCreateSession } from "../api/graphql-docs";
import { agentMarkText, agentTip, agentUnusable, commonNotes, showAgentPicker, supportsOutputStyle } from "../composables/agentView";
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
    assert.equal(agentMarkText({ agent: "codex", capabilities: null }), "codex");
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
  test("createSession names the agent argument only when asked", () => {
    assert.ok(!mCreateSession().includes("agent:"));
    assert.ok(mCreateSession(undefined, true).includes("$agent: String"));
    assert.ok(mCreateSession(undefined, true).includes("agent: $agent"));
  });
});
