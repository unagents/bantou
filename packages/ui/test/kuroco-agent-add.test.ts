import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addKurocoAgent, CREATE_KUROCO_AGENT_MUTATION, KUROCO_AGENTS_QUERY, kurocoAuthLine, kurocoCandidates, kurocoFreeName, REMOVE_KUROCO_AGENT_MUTATION, type KurocoAddDeps, type KurocoSavedAgent } from "../api/kuroco-agent-add";
import type { KurocoAuthAppOutcome, KurocoAuthState, KurocoAuthView } from "../api/kuroco-auth-gate";

const view = (state: KurocoAuthState, over: Partial<KurocoAuthView> = {}): KurocoAuthView => ({
  agentName: "demo",
  state,
  methods: [{ type: "oauth", id: "browser", label: "ブラウザでログイン" }],
  method: null,
  expiresAt: null,
  detail: null,
  confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
  needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
  ...over,
});
const row = (name: string, agentName: string, modelKey: string | null): KurocoSavedAgent => ({ id: "k-1", name, agentName, modelKey, createdAt: "2026-12-28T12:00:00.000Z" });

/** The caller-side fixture: the auth states in order, how the auth screen ends (absent: no Host), and what the save does. */
function fake(states: KurocoAuthState[], host?: KurocoAuthAppOutcome | (() => Promise<KurocoAuthAppOutcome>), create?: () => Promise<KurocoSavedAgent>) {
  const calls: string[] = [];
  const rows: KurocoSavedAgent[] = [];
  let i = 0;
  const deps: KurocoAddDeps = {
    readAuth: async (n) => { calls.push(`read:${n}`); const s = states[i++]; if (!s) throw new Error("no more states"); return view(s); },
    create: async (name, agentName, modelKey) => { calls.push("create"); const a = create ? await create() : row(name, agentName, modelKey); rows.push(a); return a; },
    ...(host !== undefined ? { showAuthApp: async (v: KurocoAuthView) => { calls.push(`show:${v.state}`); return typeof host === "function" ? host() : host; } } : {}),
  };
  return { deps, calls, rows };
}
const INPUT = { name: "My Demo", agentName: "demo", modelKey: null };

describe("kurocoCandidates", () => {
  test("null / undefined (a center that cannot tell): no candidates, the screen stays as it was", () => {
    assert.deepEqual(kurocoCandidates(null), []);
    assert.deepEqual(kurocoCandidates(undefined), []);
  });
  test("by name; the default is kept only when it is one of the models", () => {
    const c = kurocoCandidates([
      { agentName: "zeta", models: [{ id: "m1", label: "one" }], defaultModelId: "gone" },
      { agentName: "alpha", models: [{ id: "m1", label: "one" }, { id: "m2", label: "two" }], defaultModelId: "m2" },
      { agentName: "", models: [], defaultModelId: null },
    ]);
    assert.deepEqual(c, [
      { agentName: "alpha", models: [{ id: "m1", label: "one" }, { id: "m2", label: "two" }], defaultModelId: "m2" },
      { agentName: "zeta", models: [{ id: "m1", label: "one" }], defaultModelId: null },
    ]);
  });
});

describe("kurocoFreeName", () => {
  test("the agent's own name, else -2, -3…; a slash is not carried into the name; at most 40 characters", () => {
    assert.equal(kurocoFreeName("demo", []), "demo");
    assert.equal(kurocoFreeName("demo", ["demo"]), "demo-2");
    assert.equal(kurocoFreeName("demo", ["demo", "demo-2"]), "demo-3");
    assert.equal(kurocoFreeName("org/agent", []), "org-agent");
    assert.ok([...kurocoFreeName("x".repeat(80), ["x".repeat(36)])].length <= 40);
    assert.equal(kurocoFreeName("", []), "agent");
  });
});

describe("kurocoAuthLine", () => {
  test("ok / needed / blocked by state", () => {
    const tone = (s: KurocoAuthState) => kurocoAuthLine(view(s)).tone;
    assert.deepEqual(["NOT_REQUIRED", "AUTHENTICATED"].map((s) => tone(s as KurocoAuthState)), ["ok", "ok"]);
    assert.deepEqual(["UNCONFIGURED", "EXPIRED", "INVALID"].map((s) => tone(s as KurocoAuthState)), ["needed", "needed", "needed"]);
    assert.deepEqual(["UNSUPPORTED", "UNKNOWN_AGENT", "BAD_CONTRACT", "STATUS_FAILED"].map((s) => tone(s as KurocoAuthState)), ["blocked", "blocked", "blocked", "blocked"]);
  });
  test("an unsupported agent is not said to need no auth", () => {
    const l = kurocoAuthLine(view("UNSUPPORTED"));
    assert.match(l.text, /未対応/);
    assert.doesNotMatch(l.text, /要りません/);
  });
  test("the expiry and the plugin's non-secret line are shown when given", () => {
    assert.match(kurocoAuthLine(view("AUTHENTICATED", { expiresAt: "2027-01-01T00:00:00Z" })).text, /2027-01-01T00:00:00Z/);
    assert.match(kurocoAuthLine(view("INVALID", { detail: "the key was rejected" })).text, /the key was rejected/);
  });
  test("every state has its own line", () => {
    const all: KurocoAuthState[] = ["UNKNOWN_AGENT", "UNSUPPORTED", "NOT_REQUIRED", "AUTHENTICATED", "UNCONFIGURED", "EXPIRED", "INVALID", "BAD_CONTRACT", "STATUS_FAILED"];
    assert.equal(new Set(all.map((s) => kurocoAuthLine(view(s)).text)).size, all.length);
  });
});

describe("addKurocoAgent: a row is made", () => {
  for (const s of ["NOT_REQUIRED", "AUTHENTICATED"] as const) {
    test(`${s}: saved without the auth screen (also with no Host)`, async () => {
      const f = fake([s]);
      const r = await addKurocoAgent(f.deps, INPUT);
      assert.deepEqual(r, { ok: true, agent: row("My Demo", "demo", null), authShown: false });
      assert.deepEqual(f.calls, ["read:demo", "create"]);
    });
  }
  test("needs auth: the auth screen, the status read again, then the save with the chosen model", async () => {
    const f = fake(["EXPIRED", "AUTHENTICATED"], "completed");
    const r = await addKurocoAgent(f.deps, { ...INPUT, modelKey: "m1" });
    assert.deepEqual(r, { ok: true, agent: row("My Demo", "demo", "m1"), authShown: true });
    assert.deepEqual(f.calls, ["read:demo", "show:EXPIRED", "read:demo", "create"]);
  });
});

describe("addKurocoAgent: no row", () => {
  test("cancelled", async () => {
    const f = fake(["UNCONFIGURED"], "cancelled");
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual([r.ok, !r.ok && r.reason, r.authShown], [false, "cancelled", true]);
    assert.deepEqual(f.rows, []);
  });
  test("no Host: an agent that needs auth is refused with host-unavailable", async () => {
    const f = fake(["UNCONFIGURED"]);
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual([r.ok, !r.ok && r.reason, r.authShown], [false, "host-unavailable", false]);
    assert.deepEqual(f.calls, ["read:demo"]);
  });
  test("unsupported (no auth declared): refused, the auth screen is not shown", async () => {
    const f = fake(["UNSUPPORTED"], "completed");
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual([r.ok, !r.ok && r.reason], [false, "unsupported"]);
    assert.deepEqual(f.calls, ["read:demo"]);
  });
  test("completed but still not authenticated", async () => {
    const f = fake(["UNCONFIGURED", "UNCONFIGURED"], "completed");
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual([r.ok, !r.ok && r.reason], [false, "not-authenticated"]);
    assert.ok(!f.calls.includes("create"));
  });
  test("the center refuses the save (its own auth gate, a name in use): its line is shown, no row", async () => {
    const f = fake(["AUTHENTICATED"], undefined, async () => { throw Object.assign(new Error("OPERATION_FAILED: demo: 認証の期限が切れている"), { reason: "KUROCO_AUTH_REQUIRED" }); });
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual(r, { ok: false, reason: "save-failed", text: "demo: 認証の期限が切れている", authShown: false });
    assert.deepEqual(f.rows, []);
  });
  test("the save fails after the auth screen: authShown stays true", async () => {
    const f = fake(["UNCONFIGURED", "AUTHENTICATED"], "completed", async () => { throw new Error("名前「My Demo」は使われている"); });
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual(r, { ok: false, reason: "save-failed", text: "名前「My Demo」は使われている", authShown: true });
  });
  test("the status cannot be read (the call throws): a refusal, never a throw, no save", async () => {
    const f = fake([]);
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.deepEqual([r.ok, !r.ok && r.reason], [false, "status-failed"]);
    assert.ok(!f.calls.includes("create"));
  });
  test("the auth screen throws: a refusal, no save", async () => {
    const f = fake(["UNCONFIGURED"], async () => { throw new Error("host down"); });
    const r = await addKurocoAgent(f.deps, INPUT);
    assert.equal(r.ok, false);
    assert.ok(!f.calls.includes("create"));
  });
});

describe("documents", () => {
  test("the save sends a name, the registered name and a model key only", () => {
    assert.match(CREATE_KUROCO_AGENT_MUTATION, /^mutation /);
    assert.match(CREATE_KUROCO_AGENT_MUTATION, /\$name: String!, \$agentName: String!, \$modelKey: String\)/);
    for (const d of [KUROCO_AGENTS_QUERY, CREATE_KUROCO_AGENT_MUTATION, REMOVE_KUROCO_AGENT_MUTATION]) assert.ok(!/secret|token|password|credential/i.test(d));
  });
});
