import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_INSTRUCTIONS_MAX, agentInstructionsError, agentInstructionsMap, agentInstructionsPatch } from "../api/agent-instructions-util";
import { M_SET_SESSION_AGENT_INSTRUCTIONS, M_UPDATE_SESSION_SETTINGS, Q_SESSION_AGENT_INSTRUCTIONS, Q_SESSION_SETTINGS } from "../api/graphql-docs";

test("agentInstructionsMap: agent id → text; anything else is dropped", () => {
  assert.deepEqual(agentInstructionsMap({ claude: "a", work: "b" }), { claude: "a", work: "b" });
  assert.deepEqual(agentInstructionsMap({ claude: "", work: 1, "": "x", ok: "y" }), { ok: "y" });
  assert.deepEqual(agentInstructionsMap(null), {});
  assert.deepEqual(agentInstructionsMap(undefined), {});
  assert.deepEqual(agentInstructionsMap(["a"]), {});
  assert.deepEqual(agentInstructionsMap("a"), {});
});

test("agentInstructionsPatch: one agent's text; a blank text is null (removes that agent's text only)", () => {
  assert.deepEqual(agentInstructionsPatch("work", "do this"), { agentInstructions: { work: "do this" } });
  assert.deepEqual(agentInstructionsPatch("work", ""), { agentInstructions: { work: null } });
  assert.deepEqual(agentInstructionsPatch("work", "  \n "), { agentInstructions: { work: null } });
});

test("agentInstructionsError: the same limit as the center", () => {
  assert.equal(agentInstructionsError("a".repeat(AGENT_INSTRUCTIONS_MAX)), null);
  assert.match(agentInstructionsError("a".repeat(AGENT_INSTRUCTIONS_MAX + 1)) ?? "", /16000 文字以内/);
});

test("the documents: agentInstructions is asked in requests of its own, not in the session settings' main ones", () => {
  assert.match(Q_SESSION_AGENT_INSTRUCTIONS, /sessionSettings\(name: \$name\) \{ agentInstructions \}/);
  assert.match(M_SET_SESSION_AGENT_INSTRUCTIONS, /updateSessionSettings\(name: \$name, settings: \$settings\) \{ agentInstructions \}/);
  assert.ok(!/agentInstructions/.test(Q_SESSION_SETTINGS));
  assert.ok(!/agentInstructions/.test(M_UPDATE_SESSION_SETTINGS));
});
