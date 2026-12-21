import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import { mCreateSession, mUpdateSession, mWakeSession, qSessions, sessionFields, toSession, type GqlSession } from "../api/graphql-docs";
import { createSessionFieldsFallback, isLockFieldRejection, rejectedSessionFields, type SessionFieldSet } from "../api/session-fields-util";
import { terminalAutoRepliesOf } from "../../protocol/src/terminal-auto-reply";

const rejectField = (f: string) => new GraphqlError(`Cannot query field "${f}" on type "Session".`, "GRAPHQL_VALIDATION_FAILED");
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** What each version of the center knows (0.1.80: none, 0.1.81: inputLocked only, 0.1.96: no model yet, newer: all). */
const VERSIONS = {
  "0.1.80": { inputLocked: false, agent: false, agentExtras: false, model: false, effectiveModel: false, agentId: false, view: false, modelView: false },
  "0.1.81": { inputLocked: true, agent: false, agentExtras: false, model: false, effectiveModel: false, agentId: false, view: false, modelView: false },
  "0.1.96": { inputLocked: true, agent: true, agentExtras: false, model: false, effectiveModel: false, agentId: false, view: false, modelView: false },
  w32: { inputLocked: true, agent: true, agentExtras: false, model: true, effectiveModel: false, agentId: false, view: false, modelView: false },
  w38: { inputLocked: true, agent: true, agentExtras: false, model: true, effectiveModel: true, agentId: false, view: false, modelView: false },
  w37: { inputLocked: true, agent: true, agentExtras: false, model: true, effectiveModel: true, agentId: true, view: false, modelView: false },
  ui6: { inputLocked: true, agent: true, agentExtras: false, model: true, effectiveModel: true, agentId: true, view: true, modelView: false },
  new: { inputLocked: true, agent: true, agentExtras: true, model: true, effectiveModel: true, agentId: true, view: true, modelView: true },
};
/** A center of that version: validation-rejects (in document order) the first field it does not know; otherwise answers. */
const center = (v: SessionFieldSet, sent: SessionFieldSet[]) => async (f: SessionFieldSet) => {
  sent.push(f);
  if (f.inputLocked && !v.inputLocked) throw rejectField("inputLocked");
  if (f.agent && !v.agent) throw rejectField("agent");
  if (f.agent && f.agentExtras && !v.agentExtras) throw new GraphqlError('Cannot query field "tempChat" on type "AgentCapabilities".', "GRAPHQL_VALIDATION_FAILED");
  if (f.model && !v.model) throw rejectField("model");
  if (f.effectiveModel && !v.effectiveModel) throw rejectField("effectiveModel");
  if (f.agentId && !v.agentId) throw rejectField("agentId");
  if (f.view && !v.view) throw rejectField("view");
  if (f.modelView && !v.modelView) throw rejectField("modelId");
  return f;
};

test("every document that returns a session asks for every optional field, and leaves out a group on request", () => {
  for (const doc of [qSessions(), mCreateSession(), mUpdateSession(), mWakeSession()]) {
    assert.ok(doc.includes(sessionFields()));
    assert.match(doc, /inputLocked agent backgroundKnown capabilities \{ label remoteUrl backgroundCount outputStyle instructions tempChat modelExample \} model/);
  }
  assert.ok(!qSessions({ inputLocked: false, agent: true, model: true }).includes("inputLocked"));
  assert.ok(qSessions({ inputLocked: true, agent: false, model: true }).includes("inputLocked") && !qSessions({ inputLocked: true, agent: false, model: true }).includes(" agent "));
  const none = qSessions({ inputLocked: false, agent: false, model: false });
  assert.ok(!/\b(inputLocked|agent|capabilities|model)\b/.test(none));
  assert.ok(!qSessions({ inputLocked: true, agent: true, model: false }).includes(" model"));
});

test("W33: an older center that rejects Session.model drops only the model group; toSession keeps model (null = the default)", async () => {
  assert.deepEqual(rejectedSessionFields(rejectField("model")), ["model"]);
  assert.deepEqual(rejectedSessionFields(rejectField("effectiveModel")), ["effectiveModel"]);
  // a model field of another type (e.g. Remote.model) is not the Session group
  assert.deepEqual(rejectedSessionFields(new GraphqlError('Cannot query field "model" on type "Remote".', "GRAPHQL_VALIDATION_FAILED")), []);
  const base = { name: "a", activity: "idle", remote: null } as unknown as GqlSession;
  assert.equal(toSession(base).model, undefined);
  assert.equal(toSession({ ...base, model: null } as unknown as GqlSession).model, null);
  assert.equal(toSession({ ...base, model: "gpt-5" } as unknown as GqlSession).model, "gpt-5");
});

test("every version of the center answers the list, with the fields it knows, and the calls are as few as the unknown groups", async () => {
  const expected = { "0.1.80": 8, "0.1.81": 7, "0.1.96": 7, w32: 6, w38: 5, w37: 4, ui6: 3, new: 1 } as const;
  for (const [name, v] of Object.entries(VERSIONS)) {
    const ask = createSessionFieldsFallback(async () => `c-${name}`);
    const sent: SessionFieldSet[] = [];
    const got = await ask(center(v, sent));
    assert.deepEqual(got, v, name);
    assert.equal(sent.length, expected[name as keyof typeof expected], name);
    // remembered: the next call sends the reduced one at once
    sent.length = 0;
    assert.deepEqual(await ask(center(v, sent)), v);
    assert.equal(sent.length, 1);
  }
});

test("a center that was switched to is tried with every field again; the same URL after forget() too", async () => {
  let key = "old";
  const ask = createSessionFieldsFallback(async () => key);
  const sent: SessionFieldSet[] = [];
  await ask(center(VERSIONS["0.1.80"], sent));
  assert.equal(sent.length, 8);
  key = "new";
  assert.deepEqual(await ask(center(VERSIONS.new, sent)), VERSIONS.new);
  key = "old";
  sent.length = 0;
  await ask(center(VERSIONS["0.1.80"], sent));
  assert.equal(sent.length, 1); // remembered for the old one
  ask.forget(); // the stream reopened: the center at the same URL may be newer now
  sent.length = 0;
  assert.deepEqual(await ask(center(VERSIONS.new, sent)), VERSIONS.new);
  assert.equal(sent.length, 1);
});

test("any other error is thrown as it is and never sent twice (a mutation may have run)", async () => {
  for (const e of [new GraphqlError("down", "OPERATION_FAILED"), new GraphqlError("HTTP 500", undefined, 500), new GraphqlError("つながらない: x"), new Error("boom")]) {
    const ask = createSessionFieldsFallback(async () => "c");
    let n = 0;
    await assert.rejects(ask(async () => { n++; throw e; }), e);
    assert.equal(n, 1);
    const sent: SessionFieldSet[] = [];
    await ask(async (f) => { sent.push(f); return 1; });
    assert.deepEqual(sent, [{ inputLocked: true, agent: true, agentExtras: true, model: true, effectiveModel: true, agentId: true, view: true, modelView: true }]); // nothing was remembered
  }
});

test("a failure after the reduced send is thrown, not sent again", async () => {
  const ask = createSessionFieldsFallback(async () => "c");
  let n = 0;
  await assert.rejects(ask(async (f) => { n++; throw f.agent ? rejectField("agent") : new GraphqlError("down", "OPERATION_FAILED"); }), /down/);
  assert.equal(n, 2);
});

test("a validation error for a field of neither group (or a parse error) is not asked again", async () => {
  const ask = createSessionFieldsFallback(async () => "c");
  let n = 0;
  const other = new GraphqlError('Cannot query field "title" on type "Session". Did you mean "name"?', "GRAPHQL_VALIDATION_FAILED");
  await assert.rejects(ask(async () => { n++; throw other; }), other);
  assert.equal(n, 1);
  assert.ok(!isLockFieldRejection(new GraphqlError("Syntax Error: Expected Name, found <EOF>.", "GRAPHQL_PARSE_FAILED")));
  assert.ok(isLockFieldRejection(new GraphqlError('Cannot query field "inputLocked" on type "Session". Did you mean "sleeping"?', "GRAPHQL_VALIDATION_FAILED")));
});

test("a center that knows agent but not capabilities.outputStyle drops the agent group; the three versions are unchanged", async () => {
  const rejectCap = new GraphqlError('Cannot query field "outputStyle" on type "AgentCapabilities".', "GRAPHQL_VALIDATION_FAILED");
  assert.deepEqual(rejectedSessionFields(rejectCap), ["agent", "agentExtras"]);
  assert.deepEqual(rejectedSessionFields(rejectField("inputLocked")), ["inputLocked"]);
  assert.deepEqual(rejectedSessionFields(rejectField("agent")), ["agent", "agentExtras"]);
  assert.deepEqual(rejectedSessionFields(rejectField("capabilities")), ["agent", "agentExtras"]);
  assert.deepEqual(rejectedSessionFields(rejectField("name")), []);
  // outputStyle is part of the capabilities selection of the agent group, not a group of its own
  assert.ok(qSessions({ inputLocked: true, agent: true, model: true }).includes("outputStyle"));
  assert.ok(!qSessions({ inputLocked: true, agent: false, model: true }).includes("outputStyle"));
  const old = { inputLocked: true, agent: false, agentExtras: false, model: true, effectiveModel: true, agentId: true, view: true, modelView: true };
  const sent: SessionFieldSet[] = [];
  const ask = createSessionFieldsFallback(async () => "c-cap");
  const got = await ask(async (f) => {
    sent.push(f);
    if (f.agent) throw rejectCap;
    return f;
  });
  assert.deepEqual(got, old);
  assert.equal(sent.length, 2);
});

test("toSession: an answer without the new fields keeps agent and capabilities absent (older center); the center's agent and capabilities are kept", () => {
  const base = { name: "a", activity: "idle", remote: null } as unknown as GqlSession;
  const old = toSession(base);
  assert.equal(old.agent, undefined);
  assert.equal(old.capabilities, null);
  const caps = { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" };
  const now = toSession({ ...base, agent: "codex", capabilities: null } as unknown as GqlSession);
  assert.equal(now.agent, "codex");
  assert.equal(now.capabilities, null);
  assert.deepEqual(toSession({ ...base, agent: "claude", capabilities: caps } as unknown as GqlSession).capabilities, caps);
});

test("while input is held only the auto-replies are picked out (what the terminal view sends)", () => {
  const out = (s: string) => String.fromCharCode(...terminalAutoRepliesOf(bytes(s)));
  assert.equal(out("a"), "");
  assert.equal(out("\r"), "");
  assert.equal(out("\x1b"), "");
  assert.equal(out("\x1b\r"), ""); // shift+enter
  assert.equal(out("\x1b[200~hi\x1b[201~"), ""); // a paste
  assert.equal(out("\x1b[?1;2c"), "\x1b[?1;2c"); // DA1
  assert.equal(out("ab\x1b[12;5Rcd"), "\x1b[12;5R");
});


test("W37: an older center that rejects Session.agentId drops only that group; the documents ask for agentId agentName", () => {
  assert.deepEqual(rejectedSessionFields(rejectField("agentId")), ["agentId"]);
  assert.deepEqual(rejectedSessionFields(rejectField("agentName")), ["agentId"]);
  assert.match(qSessions(), / model effectiveModel agentId agentName/);
  assert.ok(!qSessions({ inputLocked: true, agent: true, model: true, agentId: false }).includes("agentId"));
  assert.ok(!qSessions({ inputLocked: true, agent: true, model: true }).includes("agentId"));
});

test("UI6: an older center that rejects Session.view drops only that group (its sessions are terminals); the documents ask for view", () => {
  assert.deepEqual(rejectedSessionFields(rejectField("view")), ["view"]);
  assert.match(qSessions(), / agentId agentName view/);
  assert.ok(!qSessions({ inputLocked: true, agent: true, model: true, agentId: true, view: false, modelView: false }).includes(" view"));
  const base = { name: "a", activity: "idle", remote: null } as unknown as GqlSession;
  assert.equal(toSession(base).view, undefined);
  assert.equal(toSession({ ...base, view: "conversation" } as unknown as GqlSession).view, "conversation");
});
