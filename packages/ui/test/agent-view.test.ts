import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mCreateSession } from "../api/graphql-docs";
import { agentMarkText, agentTip, agentUnusable, commonNotes, showAgentPicker, supportsOutputStyle } from "../composables/agentView";
import type { CenterAgent } from "../api/sessions";

const caps = { label: "Codex", remoteUrl: false, backgroundCount: false, instructions: "frozen-at-conversation-start" };
const claude: CenterAgent = { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, instructions: "every-launch" } };
const codex: CenterAgent = { id: "codex", label: "Codex", available: true, reason: null, capabilities: caps };

describe("agent view", () => {
  test("the picker shows only when the center knows an agent besides claude", () => {
    assert.equal(showAgentPicker([claude]), false);
    assert.equal(showAgentPicker([]), false);
    assert.equal(showAgentPicker([claude, codex]), true);
    assert.equal(showAgentPicker([claude, { ...codex, available: false, reason: "x", capabilities: null }]), true);
  });
  test("claude is never marked nor unusable (an older center gives it no capabilities)", () => {
    assert.equal(agentMarkText({ agent: "claude", capabilities: null }), null);
    assert.equal(agentMarkText({}), null);
    assert.equal(agentUnusable({ agent: "claude", capabilities: null, lastError: "x" }), null);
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
  test("output style is claude's only", () => {
    assert.equal(supportsOutputStyle("claude"), true);
    assert.equal(supportsOutputStyle("codex"), false);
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
