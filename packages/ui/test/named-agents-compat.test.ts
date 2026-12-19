import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { namedAgentDocs, NAMED_AGENT_FIELDS, NAMED_AGENT_FIELDS_LEGACY, M_SUBMIT_AGENT_CREDENTIAL, S_NAMED_AGENT_CHANGED } from "../api/graphql-docs";
import { compatFor, resetNamedAgentCompat, statusFromLegacyLogin, withCompat, withLoginFields } from "../api/named-agents-compat";

const OLD = { id: "claude", name: "claude", kind: "claude", isDefault: true, path: null, version: null, sessions: [], sessionCount: 0 };
const rejection = () => Object.assign(new Error('Cannot query field "loginStatus" on type "NamedAgent".'), { code: "GRAPHQL_VALIDATION_FAILED" });

describe("named agents compat (A.12)", () => {
  test("old fields are a subset of the new document", () => {
    assert.ok(NAMED_AGENT_FIELDS.startsWith(NAMED_AGENT_FIELDS_LEGACY));
    assert.ok(String(namedAgentDocs(NAMED_AGENT_FIELDS).Q_NAMED_AGENTS).includes("loginStatus"));
    assert.ok(!String(namedAgentDocs(NAMED_AGENT_FIELDS_LEGACY).Q_NAMED_AGENTS).includes("loginStatus"));
    assert.ok(String(S_NAMED_AGENT_CHANGED).includes("namedAgentChanged"));
    assert.ok(String(M_SUBMIT_AGENT_CREDENTIAL).includes("$credential: String!"));
  });
  test("login → loginStatus table", () => {
    assert.equal(statusFromLegacyLogin("OK").status, "SIGNED_IN");
    assert.equal(statusFromLegacyLogin("NONE").status, "NEEDS_LOGIN");
    assert.equal(statusFromLegacyLogin("IN_PROGRESS").status, "IN_PROGRESS");
    const u = statusFromLegacyLogin("UNKNOWN");
    assert.deepEqual(u, { status: "UNAVAILABLE", reason: "確認できない" });
  });
  test("an old row gets the new fields; home from isDefault", () => {
    const a = withLoginFields({ ...OLD, login: "OK" });
    assert.equal(a.loginStatus, "SIGNED_IN");
    assert.equal(a.loginHome, "TERMINAL");
    assert.equal(withLoginFields({ ...OLD, isDefault: false, login: "NONE" }).loginHome, "OWN");
  });
  test("a new row is kept", () => {
    const a = withLoginFields({ ...OLD, login: "UNKNOWN", loginStatus: "CHECKING" as const, loginHome: "OWN" as const, checkedAt: null });
    assert.equal(a.loginStatus, "CHECKING");
    assert.equal(a.loginHome, "OWN");
  });
  test("a schema rejection retries once with the old fields and remembers it", async () => {
    const state = { legacy: false, noColor: false };
    const seen: boolean[] = [];
    const run = async (legacy: boolean) => { seen.push(legacy); if (!legacy) throw rejection(); return "ok"; };
    assert.equal(await withCompat(state, run), "ok");
    // 0.1.112's fields, then the 0.1.111 ones (still rejected), then the oldest
    assert.deepEqual(seen, [false, false, true]);
    assert.equal(state.legacy, true);
    seen.length = 0;
    await withCompat(state, run);
    assert.deepEqual(seen, [true]);
  });
  test("a 0.1.111 center (rejects only the colour and the default) is remembered as noColor, not legacy", async () => {
    const state = { legacy: false, noColor: false };
    let calls = 0;
    const run = async () => { if (++calls === 1) throw rejection(); return "ok"; };
    assert.equal(await withCompat(state, run), "ok");
    assert.deepEqual([calls, state.noColor, state.legacy], [2, true, false]);
  });
  test("two reads at once on a 0.1.111 center: the one whose full document is rejected after the other learned noColor is not taken for an older center", async () => {
    const state = { legacy: false, noColor: false };
    const seen: string[] = [];
    const gate: (() => void)[] = [];
    // each full request waits for both to be in flight, then both are rejected; the retry (the 0.1.111 document) is answered
    const run = (id: string) => async () => {
      const full = !state.noColor;
      seen.push(`${id}:${full ? "full" : "111"}`);
      if (full) { await new Promise<void>((r) => { gate.push(r); if (gate.length === 2) gate.forEach((g) => g()); }); throw rejection(); }
      return id;
    };
    const out = await Promise.all([withCompat(state, run("a")), withCompat(state, run("b"))]);
    assert.deepEqual(out, ["a", "b"]);
    assert.deepEqual([state.noColor, state.legacy], [true, false]);
  });
  test("another error is not swallowed and does not switch", async () => {
    const state = { legacy: false, noColor: false };
    await assert.rejects(withCompat(state, async () => { throw new Error("network down"); }), /network down/);
    assert.equal(state.legacy, false);
  });
  test("what was learned is kept per center, and forgotten on a reset (the center may have been updated)", () => {
    compatFor("http://a/graphql").legacy = true;
    assert.equal(compatFor("http://a/graphql").legacy, true);
    assert.equal(compatFor("http://b/graphql").legacy, false);
    resetNamedAgentCompat();
    assert.equal(compatFor("http://a/graphql").legacy, false);
  });
});
