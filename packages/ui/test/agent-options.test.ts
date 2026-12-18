import assert from "node:assert/strict";
import { test } from "node:test";
import { extraOptionsOf, optionValueMap, type AgentOptionSpec } from "../api/agent-options-util";
import { M_SET_SESSION_AGENT_OPTION, Q_AGENT_OPTIONS, Q_SESSION_AGENT_OPTIONS, qSessions } from "../api/graphql-docs";

const model: AgentOptionSpec = { key: "model", label: "model", kind: "text", choices: null, help: null, applies: "next-launch" };
const project: AgentOptionSpec = { key: "project", label: "project", kind: "text", choices: null, help: "Studio の project の名前", applies: "next-launch" };
const all = [
  { id: "claude", options: [model] },
  { id: "jai", options: [model, project] },
];

test("extraOptionsOf: the items of the kind without the model; an unknown kind has none", () => {
  assert.deepEqual(extraOptionsOf(all, "jai"), [project]);
  assert.deepEqual(extraOptionsOf(all, "claude"), []);
  assert.deepEqual(extraOptionsOf(all, "nope"), []);
  assert.deepEqual(extraOptionsOf([], "jai"), []);
});

test("optionValueMap: key → value; null / undefined is empty", () => {
  assert.deepEqual(optionValueMap([{ key: "project", value: "p1" }]), { project: "p1" });
  assert.deepEqual(optionValueMap(null), {});
  assert.deepEqual(optionValueMap(undefined), {});
});

test("the documents: options and agentOptions are asked in requests of their own, not in the sessions list", () => {
  assert.match(Q_AGENT_OPTIONS, /agents \{ id options \{ key label kind choices \{ value label \} help applies \} \}/);
  assert.match(Q_SESSION_AGENT_OPTIONS, /session\(name: \$name\) \{ name agentOptions \{ key value \} \}/);
  assert.match(M_SET_SESSION_AGENT_OPTION, /setSessionAgentOption\(name: \$name, key: \$key, value: \$value\)/);
  assert.ok(!/agentOptions|options \{/.test(qSessions()));
});
