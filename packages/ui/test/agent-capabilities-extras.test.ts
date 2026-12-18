import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import { qSessions } from "../api/graphql-docs";
import { ALL_SESSION_FIELDS, createSessionFieldsFallback, rejectedSessionFields, type SessionFieldSet } from "../api/session-fields-util";
import { modelExample } from "../composables/agentView";
import { canOpenTemp, TEMP_FEATURE } from "../composables/tempChat";

const rejectCap = (f: string) => new GraphqlError(`Cannot query field "${f}" on type "AgentCapabilities".`, "GRAPHQL_VALIDATION_FAILED");

test("canOpenTemp: the center's capabilities.tempChat decides; without it (older center) only a claude session", () => {
  const f = [TEMP_FEATURE];
  // the center tells it: any agent kind, no kind is named here
  assert.equal(canOpenTemp(f, "jai", true), true);
  assert.equal(canOpenTemp(f, "claude", false), false);
  assert.equal(canOpenTemp(f, "codex", false), false);
  // an older center: as before
  assert.equal(canOpenTemp(f, undefined), true);
  assert.equal(canOpenTemp(f, "claude"), true);
  assert.equal(canOpenTemp(f, "claude", null), true);
  assert.equal(canOpenTemp(f, "codex"), false);
  assert.equal(canOpenTemp(f, "jai"), false);
  // a center without the feature never opens one
  assert.equal(canOpenTemp([], "claude", true), false);
  assert.equal(canOpenTemp(null, "claude", true), false);
});

test("modelExample: the center's example is shown; without it the texts of before", () => {
  assert.equal(modelExample("jai", "jai-large、jai-small"), "例: jai-large、jai-small");
  assert.equal(modelExample("codex", "x"), "例: x");
  assert.equal(modelExample("codex"), "例: gpt-5-codex、gpt-5");
  assert.equal(modelExample("claude", null), "例: opus、sonnet、claude-sonnet-4-5");
  assert.equal(modelExample("jai", ""), "例: その agent の model の名前");
});

test("a center that knows the agent group but not tempChat / modelExample drops only the extras", async () => {
  assert.deepEqual(rejectedSessionFields(rejectCap("tempChat")), ["agentExtras"]);
  assert.deepEqual(rejectedSessionFields(rejectCap("modelExample")), ["agentExtras"]);
  assert.ok(qSessions().includes("instructions tempChat modelExample }"));
  const without = qSessions({ ...ALL_SESSION_FIELDS, agentExtras: false });
  assert.ok(without.includes("capabilities { label remoteUrl backgroundCount outputStyle instructions }"));
  assert.ok(!/tempChat|modelExample/.test(without));
  // without the agent group nothing of the extras is asked either
  assert.ok(!/tempChat|modelExample|capabilities/.test(qSessions({ ...ALL_SESSION_FIELDS, agent: false })));
  const sent: SessionFieldSet[] = [];
  const ask = createSessionFieldsFallback(async () => "c-extras");
  const got = await ask(async (f) => {
    sent.push(f);
    if (f.agentExtras) throw rejectCap("tempChat");
    return f;
  });
  assert.deepEqual(got, { ...ALL_SESSION_FIELDS, agentExtras: false });
  assert.equal(sent.length, 2);
});
