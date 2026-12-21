// Every GraphQL document the screens can send, validated against the released center's schema (tag v0.1.121, commit 3e58eeed / a6fdcaf: the graphql dir is identical).
// Shared by released-center-docs.test.ts. Pure: no Nuxt / Tauri import.
import { buildSchema, parse, validate, type GraphQLSchema } from "graphql";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as docs from "../../../ui/api/graphql-docs";
import { ALL_SESSION_FIELDS } from "../../../ui/api/session-fields-util";
import * as approvalDocs from "../../../ui/api/approval-docs";
import * as conversation from "../../../ui/api/conversation";
import * as features from "../../../ui/api/center-features";
import * as remote from "../../../ui/api/remote-agent-docs";
import * as temp from "../../../ui/composables/tempChat";
import type { SessionFieldSet } from "../../../ui/api/session-fields-util";

export const RELEASED_SDL = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "center-v0.1.121.graphql");
export const releasedSchema = (): GraphQLSchema => buildSchema(readFileSync(RELEASED_SDL, "utf8"));

const isDoc = (v: unknown): v is string => typeof v === "string" && /^\s*(query|mutation|subscription)\s/.test(v);

/** name → document text, for every exported document string and every document builder (called with the field sets the screens use). */
export function allDocuments(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [mod, m] of Object.entries({ docs, approvalDocs, conversation, features, remote, temp }) as [string, Record<string, unknown>][]) {
    for (const [k, v] of Object.entries(m)) if (isDoc(v)) out[`${mod}.${k}`] = v;
  }
  const full: SessionFieldSet = ALL_SESSION_FIELDS;
  const sets: Record<string, SessionFieldSet> = { all: full, "no-view": { ...full, view: false }, "no-modelView": { ...full, modelView: false }, "no-agentExtras": { ...full, agentExtras: false }, "no-effective": { ...full, effectiveModel: false }, "no-model": { ...full, model: false, effectiveModel: false, modelView: false }, "no-agentId": { ...full, agentId: false }, "no-agent": { ...full, agent: false, agentExtras: false }, "no-inputLocked": { ...full, inputLocked: false }, legacy: { inputLocked: false, agent: false, model: false } };
  for (const [n, f] of Object.entries(sets)) {
    // what the screens send to the released center after rejectedSessionFields drops "modelView": the same set without it
    if (f.modelView) {
      const r = { ...f, modelView: false };
      out[`qSessions[${n}~released]`] = docs.qSessions(r);
      out[`mCreateSession[${n}~released]`] = docs.mCreateSession(r);
      out[`mCreateSession[${n}~released,agent]`] = docs.mCreateSession(r, true);
      out[`mCreateSessionWithAgentId[${n}~released]`] = docs.mCreateSessionWithAgentId(r);
      out[`mUpdateSession[${n}~released]`] = docs.mUpdateSession(r);
      out[`mWakeSession[${n}~released]`] = docs.mWakeSession(r);
    }
    out[`qSessions[${n}]`] = docs.qSessions(f);
    out[`mCreateSession[${n}]`] = docs.mCreateSession(f);
    out[`mCreateSession[${n},agent]`] = docs.mCreateSession(f, true);
    out[`mCreateSessionWithAgentId[${n}]`] = docs.mCreateSessionWithAgentId(f);
    out[`mCreateSessionWithAgentId[${n},model]`] = docs.mCreateSessionWithAgentId(f, true);
    out[`mUpdateSession[${n}]`] = docs.mUpdateSession(f);
    out[`mWakeSession[${n}]`] = docs.mWakeSession(f);
  }
  for (const [n, fields] of Object.entries({ LEGACY: docs.NAMED_AGENT_FIELDS_LEGACY, "111": docs.NAMED_AGENT_FIELDS_111, "112": docs.NAMED_AGENT_FIELDS_112, FULL: docs.NAMED_AGENT_FIELDS })) {
    for (const [k, v] of Object.entries(docs.namedAgentDocs(fields))) out[`namedAgentDocs[${n}].${k}`] = v;
  }
  for (const k of ["S_NAMED_AGENT_CHANGED", "S_NAMED_AGENT_CHANGED_112", "S_NAMED_AGENT_CHANGED_111"]) { /* already exported strings */ void k; }
  return out;
}

export function invalidDocuments(schema = releasedSchema()): { name: string; errors: string[] }[] {
  return Object.entries(allDocuments()).flatMap(([name, text]) => {
    const errors = validate(schema, parse(text)).map((e) => e.message);
    return errors.length ? [{ name, errors }] : [];
  });
}
