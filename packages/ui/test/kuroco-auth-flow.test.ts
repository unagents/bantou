// The add of a Kuroco agent, end to end on the screen's side (#143): the registered list → a picked name → the line for its
// auth state → Kuroco's auth App when needed → how it ended → the save. The center and the Host are fakes that keep state,
// so a step sees what the step before it left. The branches of the gate one by one are in kuroco-auth-gate.test.ts and
// kuroco-agent-add.test.ts; this file only walks the whole way.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addKurocoAgent, kurocoAuthLine, kurocoCandidates, kurocoFreeName, type KurocoAddDeps, type KurocoSavedAgent } from "../api/kuroco-agent-add";
import type { KurocoAuthAppOutcome, KurocoAuthState, KurocoAuthView } from "../api/kuroco-auth-gate";

const REGISTERED = [
  { agentName: "beta", models: [{ id: "b1", label: "B one" }], defaultModelId: "b1" },
  { agentName: "alpha", models: [{ id: "a1", label: "A one" }, { id: "a2", label: "A two" }], defaultModelId: "a2" },
];

/** A center and a Host that keep state: the auth state by agent name, the saved rows, and what was called in order. */
function world(initial: Record<string, KurocoAuthState>, host?: (agentName: string) => KurocoAuthAppOutcome) {
  const auth: Record<string, KurocoAuthState> = { ...initial };
  const rows: KurocoSavedAgent[] = [];
  const calls: string[] = [];
  const readAuth = async (agentName: string): Promise<KurocoAuthView> => {
    calls.push(`read:${agentName}`);
    const state = auth[agentName] ?? "UNKNOWN_AGENT";
    return {
      agentName,
      state,
      methods: [{ type: "oauth", id: "browser", label: "ブラウザでログイン" }],
      method: null,
      expiresAt: null,
      detail: null,
      confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
      needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
    };
  };
  const deps: KurocoAddDeps = {
    readAuth,
    create: async (name, agentName, modelKey) => {
      calls.push(`create:${name}`);
      if (rows.some((r) => r.name === name)) throw new Error(`名前「${name}」は使われている`);
      const a: KurocoSavedAgent = { id: `k-${rows.length + 1}`, name, agentName, modelKey, createdAt: "2026-12-28T12:00:00.000Z" };
      rows.push(a);
      return a;
    },
    ...(host
      ? {
          showAuthApp: async (v: KurocoAuthView) => {
            calls.push(`show:${v.agentName}`);
            const outcome = host(v.agentName);
            if (outcome === "completed") auth[v.agentName] = "AUTHENTICATED";
            return outcome;
          },
        }
      : {}),
  };
  return { deps, auth, rows, calls, readAuth };
}

/** What the screen does for one pick: the candidate by name, a free name, the model, the line, then the add. */
async function pickAndAdd(w: ReturnType<typeof world>, agentName: string, modelKey?: string) {
  const candidate = kurocoCandidates(REGISTERED).find((c) => c.agentName === agentName);
  assert.ok(candidate, `${agentName} is a candidate`);
  const name = kurocoFreeName(candidate.agentName, w.rows.map((r) => r.name));
  const line = kurocoAuthLine(await w.readAuth(candidate.agentName));
  const result = await addKurocoAgent(w.deps, { name, agentName: candidate.agentName, modelKey: modelKey ?? candidate.defaultModelId });
  return { name, line, result };
}

describe("Kuroco agent add: the whole way", () => {
  test("listing the registered agents reads no auth state and shows no auth screen", () => {
    const w = world({ alpha: "UNCONFIGURED", beta: "UNCONFIGURED" }, () => "completed");
    assert.deepEqual(kurocoCandidates(REGISTERED).map((c) => c.agentName), ["alpha", "beta"]);
    assert.deepEqual(w.calls, []);
  });

  test("a picked agent that needs auth: the line says so, the auth App is shown for that agent, then the row is saved", async () => {
    const w = world({ alpha: "UNCONFIGURED", beta: "NOT_REQUIRED" }, () => "completed");
    const { name, line, result } = await pickAndAdd(w, "alpha");
    assert.equal(line.tone, "needed");
    assert.deepEqual(result, { ok: true, agent: { id: "k-1", name: "alpha", agentName: "alpha", modelKey: "a2", createdAt: "2026-12-28T12:00:00.000Z" }, authShown: true });
    assert.equal(name, "alpha");
    // The line's own read, then the gate: read → show → read again → save.
    assert.deepEqual(w.calls, ["read:alpha", "read:alpha", "show:alpha", "read:alpha", "create:alpha"]);
  });

  test("the same agent a second time: already authenticated, so no auth screen; the name does not clash", async () => {
    const w = world({ alpha: "UNCONFIGURED" }, () => "completed");
    await pickAndAdd(w, "alpha");
    w.calls.length = 0;
    const second = await pickAndAdd(w, "alpha", "a1");
    assert.equal(second.line.tone, "ok");
    assert.deepEqual([second.result.ok, second.result.authShown, second.name], [true, false, "alpha-2"]);
    assert.ok(!w.calls.includes("show:alpha"));
    assert.deepEqual(w.rows.map((r) => [r.name, r.modelKey]), [["alpha", "a2"], ["alpha-2", "a1"]]);
  });

  test("cancelled: no row and the state is as it was; trying again and completing makes the row", async () => {
    let outcome: KurocoAuthAppOutcome = "cancelled";
    const w = world({ alpha: "EXPIRED" }, () => outcome);
    const first = await pickAndAdd(w, "alpha");
    assert.deepEqual([first.result.ok, !first.result.ok && first.result.reason, first.result.authShown], [false, "cancelled", true]);
    assert.deepEqual(w.rows, [] as KurocoSavedAgent[]);
    assert.equal(w.auth.alpha, "EXPIRED");

    outcome = "completed";
    const again = await pickAndAdd(w, "alpha");
    assert.equal(again.line.tone, "needed");
    assert.deepEqual([again.result.ok, again.result.authShown], [true, true]);
    assert.deepEqual(w.rows.map((r) => r.name), ["alpha"]);
  });

  test("auth of one agent does not let another in: the other is still asked, and its cancel leaves only the first row", async () => {
    const w = world({ alpha: "UNCONFIGURED", beta: "UNCONFIGURED" }, (n) => (n === "alpha" ? "completed" : "cancelled"));
    const a = await pickAndAdd(w, "alpha");
    const b = await pickAndAdd(w, "beta");
    assert.equal(a.result.ok, true);
    assert.equal(b.line.tone, "needed");
    assert.deepEqual([b.result.ok, !b.result.ok && b.result.reason], [false, "cancelled"]);
    assert.ok(w.calls.includes("show:beta"));
    assert.deepEqual(w.rows.map((r) => r.agentName), ["alpha"]);
  });

  test("no Host: an agent that needs no auth is added, one that needs it is refused, and nothing is shown", async () => {
    const w = world({ alpha: "UNCONFIGURED", beta: "NOT_REQUIRED" });
    const b = await pickAndAdd(w, "beta");
    const a = await pickAndAdd(w, "alpha");
    assert.deepEqual([b.line.tone, b.result.ok, b.result.authShown], ["ok", true, false]);
    assert.deepEqual([a.result.ok, !a.result.ok && a.result.reason, a.result.authShown], [false, "host-unavailable", false]);
    assert.deepEqual(w.rows.map((r) => r.agentName), ["beta"]);
    assert.ok(!w.calls.some((c) => c.startsWith("show:")));
  });
});
