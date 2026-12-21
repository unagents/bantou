import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, validate } from "graphql";
import { allDocuments, invalidDocuments, releasedSchema } from "./docs";

// AP14-27: the screens' documents against the schema of the released center (tag v0.1.121, commit 3e58eeed; fixtures/center-v0.1.121.graphql).
// The documents that do not fit are listed here, each with where it falls to. A new document that does not fit the released schema
// fails this test until it is listed with a fallback: a document that validates (`doc:`), or the screen's own handling (`handled:`).
type Landing = { doc: string } | { handled: string };
const NAMED = (n: string) => ({ doc: `namedAgentDocs[112].${n}` });
const expected = (): Record<string, Landing> => {
  const out: Record<string, Landing> = {
    // ① asks again with a document the released center knows (center.ts withCompat / docsFor, openAgentStream level)
    "docs.Q_NAMED_AGENTS": NAMED("Q_NAMED_AGENTS"),
    "docs.M_CREATE_NAMED_AGENT": NAMED("M_CREATE_NAMED_AGENT"),
    "docs.M_UPDATE_NAMED_AGENT": NAMED("M_UPDATE_NAMED_AGENT"),
    "docs.M_CHECK_AGENT_LOGIN": NAMED("M_CHECK_AGENT_LOGIN"),
    "namedAgentDocs[FULL].Q_NAMED_AGENTS": NAMED("Q_NAMED_AGENTS"),
    "namedAgentDocs[FULL].M_CREATE_NAMED_AGENT": NAMED("M_CREATE_NAMED_AGENT"),
    "namedAgentDocs[FULL].M_UPDATE_NAMED_AGENT": NAMED("M_UPDATE_NAMED_AGENT"),
    "namedAgentDocs[FULL].M_CHECK_AGENT_LOGIN": NAMED("M_CHECK_AGENT_LOGIN"),
    "docs.S_NAMED_AGENT_CHANGED": { doc: "docs.S_NAMED_AGENT_CHANGED_112" },
    "docs.S_SESSIONS_CHANGED": { doc: "docs.S_SESSIONS_CHANGED_NO_CAUSE" },
    // the delete: no estimate (namedAgentDeleteEstimate → null), the plain removal
    "docs.Q_AGENT_DELETE_ESTIMATE": { doc: "docs.M_DELETE_NAMED_AGENT" },
    "docs.M_DELETE_NAMED_AGENT_HANDOVER": { doc: "docs.M_DELETE_NAMED_AGENT" },
    // ③ the sentence 「center を更新すると選べます」 (fetchKindModels → null)
    "docs.Q_AGENT_MODELS": { handled: "fetchKindModels returns null; AgentModelSelect says 「center を更新すると選べます」" },
    // ② the section is not shown (remote-agents.ts: null)
    // the stop: stopSession is rejected by the released schema; stop-session.ts turns it into 「center を更新すると使えます」
    "docs.M_STOP_SESSION": { handled: "stopSession throws STOP_NEEDS_UPDATE; the toast says 「center を更新すると使えます」" },
    // the report after a Desktop update (#83): the released center rejects it; nothing is shown, the version is not saved, so the next connection asks again
    "docs.M_REPORT_DESKTOP_UPDATED": { handled: "centerReportDesktopUpdated rejects; reportDesktopUpdatedOrThrow does not save the version (desktop-updated-util.ts), so the next connection tries again" },
    "remote.Q_SERVERS": { handled: "fetchRemoteAgentServers returns null: the 「リモート実行」 section is not shown" },
    "remote.Q_SESSION": { handled: "fetchSessionRemoteAgents returns null: the section is not shown" },
    "remote.M_SET": { handled: "the section is not shown, so it is never sent" },
    "remote.M_REMOVE": { handled: "the section is not shown, so it is never sent" },
  };
  // the Session fields of the model rule (modelId modelLabel modelListed modelSource): rejectedSessionFields → "modelView" is left out (session-fields-util.ts)
  const all = allDocuments();
  for (const name of Object.keys(all)) {
    const m = /^(qSessions|mCreateSession|mCreateSessionWithAgentId|mUpdateSession|mWakeSession)\[([^\],~]+)(,(agent|model))?\]$/.exec(name);
    if (!m) continue;
    const [, fn, set, , extra] = m;
    const opts = extra ? `,${extra}` : "";
    // every set that asks for modelView falls to the same set without it; the `model` argument of createSession is not sent: created without it, the model is set after (sessions.ts createSessionWithAgentId)
    if (/\[no-model(View)?\b|\[legacy/.test(name) && extra !== "model") continue;
    if (set === "no-model" || set === "no-modelView" || set === "legacy") {
      if (extra === "model") out[name] = { doc: `${fn}[${set === "no-modelView" ? "no-modelView" : set}]` };
      continue;
    }
    out[name] = { doc: `${fn}[${set}~released${extra === "model" ? "" : opts}]` };
  }
  return out;
};

test("the documents that do not fit the released center are exactly these, each with a landing", () => {
  const bad = invalidDocuments().map((d) => d.name).sort();
  assert.deepEqual(bad, Object.keys(expected()).sort());
});

test("every landing that is a document validates against the released schema", () => {
  const docs = allDocuments();
  const schema = releasedSchema();
  for (const [name, landing] of Object.entries(expected())) {
    if (!("doc" in landing)) continue;
    const text = docs[landing.doc];
    assert.ok(text, `${name}: the landing ${landing.doc} is not a known document`);
    assert.deepEqual(validate(schema, parse(text)).map((e) => e.message), [], `${name} → ${landing.doc}`);
  }
});

test("the released center's own documents (older fallbacks) all validate", () => {
  const docs = allDocuments();
  const bad = invalidDocuments().map((d) => d.name);
  for (const n of ["namedAgentDocs[112].Q_NAMED_AGENTS", "docs.S_SESSIONS_CHANGED_NO_CAUSE", "docs.S_NAMED_AGENT_CHANGED_112", "qSessions[no-modelView]"]) {
    assert.ok(docs[n] && !bad.includes(n), n);
  }
});
