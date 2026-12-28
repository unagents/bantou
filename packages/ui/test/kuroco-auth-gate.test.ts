import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { confirmAfterKurocoAuth, KUROCO_AGENT_AUTH_QUERY, kurocoAuthAppUnavailable, kurocoAuthRefusalText, kurocoAuthViewOf, type KurocoAuthAppOutcome, type KurocoAuthGateRefusal, type KurocoAuthState, type KurocoAuthView } from "../api/kuroco-auth-gate";

const view = (state: KurocoAuthState): KurocoAuthView => ({
  agentName: "demo",
  state,
  methods: [{ type: "oauth", id: "browser", label: "ブラウザでログイン" }],
  method: null,
  expiresAt: null,
  detail: null,
  confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
  needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
});

/** The caller-side fixture: the reads in order, how the auth screen ends, and what was called. */
function fake(states: KurocoAuthState[], outcome: KurocoAuthAppOutcome | (() => Promise<KurocoAuthAppOutcome>) = "completed", confirm: () => Promise<string> = async () => "row-1") {
  const calls: string[] = [];
  let i = 0;
  return {
    calls,
    deps: {
      read: async () => { calls.push("read"); const s = states[i++]; if (!s) throw new Error("read: no more states"); return view(s); },
      showAuthApp: async (v: KurocoAuthView) => { calls.push(`show:${v.state}`); return typeof outcome === "function" ? outcome() : outcome; },
      confirm: async () => { calls.push("confirm"); return confirm(); },
    },
  };
}

describe("confirmAfterKurocoAuth: confirms without the auth screen", () => {
  for (const s of ["NOT_REQUIRED", "AUTHENTICATED"] as const) {
    test(`${s}: one read, then confirm`, async () => {
      const f = fake([s]);
      assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: true, value: "row-1", authShown: false });
      assert.deepEqual(f.calls, ["read", "confirm"]);
    });
  }
});

describe("confirmAfterKurocoAuth: refuses without the auth screen (no row)", () => {
  const cases: [KurocoAuthState, KurocoAuthGateRefusal][] = [
    ["UNKNOWN_AGENT", "unknown-agent"],
    ["UNSUPPORTED", "unsupported"],
    ["BAD_CONTRACT", "bad-contract"],
    ["STATUS_FAILED", "status-failed"],
  ];
  for (const [s, reason] of cases) {
    test(`${s} -> ${reason}`, async () => {
      const f = fake([s]);
      assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason, state: s, authShown: false });
      assert.deepEqual(f.calls, ["read"]);
    });
  }
});

describe("confirmAfterKurocoAuth: the auth screen", () => {
  for (const s of ["UNCONFIGURED", "EXPIRED", "INVALID"] as const) {
    test(`${s}: shown once, status read again, confirmed only when authenticated`, async () => {
      const f = fake([s, "AUTHENTICATED"]);
      assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: true, value: "row-1", authShown: true });
      assert.deepEqual(f.calls, ["read", `show:${s}`, "read", "confirm"]);
    });
  }

  test("completed, but the status still says not authenticated: no row", async () => {
    const f = fake(["UNCONFIGURED", "UNCONFIGURED"]);
    assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason: "not-authenticated", state: "UNCONFIGURED", authShown: true });
    assert.deepEqual(f.calls, ["read", "show:UNCONFIGURED", "read"]);
  });

  test("completed, then the status cannot be read: no row", async () => {
    const f = fake(["EXPIRED", "STATUS_FAILED"]);
    assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason: "status-failed", state: "STATUS_FAILED", authShown: true });
    assert.ok(!f.calls.includes("confirm"));
  });

  test("cancelled: no second read, no row", async () => {
    const f = fake(["UNCONFIGURED"], "cancelled");
    assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason: "cancelled", state: "UNCONFIGURED", authShown: true });
    assert.deepEqual(f.calls, ["read", "show:UNCONFIGURED"]);
  });

  test("shown, then failed: auth-failed with authShown (not host-unavailable), no second read, no row", async () => {
    const f = fake(["EXPIRED"], "failed");
    assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason: "auth-failed", state: "EXPIRED", authShown: true });
    assert.deepEqual(f.calls, ["read", "show:EXPIRED"]);
  });

  test("the Host cannot show it: host-unavailable, no row", async () => {
    const f = fake(["INVALID"], "unavailable");
    assert.deepEqual(await confirmAfterKurocoAuth(f.deps), { ok: false, reason: "host-unavailable", state: "INVALID", authShown: false });
    assert.deepEqual(f.calls, ["read", "show:INVALID"]);
  });

  test("the auth screen is never shown twice, even when it completes without authenticating", async () => {
    const f = fake(["UNCONFIGURED", "INVALID"]);
    await confirmAfterKurocoAuth(f.deps);
    assert.equal(f.calls.filter((c) => c.startsWith("show:")).length, 1);
  });
});

describe("kurocoAuthAppUnavailable (the default until the Host has an entry)", () => {
  test("an agent that needs auth is refused with host-unavailable, and no row is made", async () => {
    const f = fake(["UNCONFIGURED"]);
    assert.deepEqual(await confirmAfterKurocoAuth({ ...f.deps, showAuthApp: kurocoAuthAppUnavailable }), { ok: false, reason: "host-unavailable", state: "UNCONFIGURED", authShown: false });
    assert.deepEqual(f.calls, ["read"]);
  });

  test("an agent that is already authenticated is still confirmed", async () => {
    const f = fake(["AUTHENTICATED"]);
    assert.deepEqual(await confirmAfterKurocoAuth({ ...f.deps, showAuthApp: kurocoAuthAppUnavailable }), { ok: true, value: "row-1", authShown: false });
  });
});

describe("confirmAfterKurocoAuth: errors", () => {
  test("showAuthApp throws: thrown as it is, no confirm", async () => {
    const f = fake(["UNCONFIGURED"], async () => { throw new Error("host down"); });
    await assert.rejects(confirmAfterKurocoAuth(f.deps), /host down/);
    assert.ok(!f.calls.includes("confirm"));
  });

  test("the second read throws: thrown, no confirm", async () => {
    const f = fake(["UNCONFIGURED"]);
    await assert.rejects(confirmAfterKurocoAuth(f.deps), /no more states/);
    assert.ok(!f.calls.includes("confirm"));
  });

  test("confirm throws: thrown, and confirm was called once", async () => {
    const f = fake(["AUTHENTICATED"], "completed", async () => { throw new Error("name taken"); });
    await assert.rejects(confirmAfterKurocoAuth(f.deps), /name taken/);
    assert.equal(f.calls.filter((c) => c === "confirm").length, 1);
  });
});

describe("kurocoAuthViewOf", () => {
  test("the center's enum names become this screen's types, in order; an unknown type is dropped; absent extras become null", () => {
    const v = kurocoAuthViewOf({
      agentName: "demo", state: "UNCONFIGURED", confirmable: false, needsAuth: true,
      methods: [{ type: "OAUTH", id: "b", label: "B" }, { type: "PASSKEY", id: "p", label: "P" }, { type: "DEVICE_CODE", id: "d", label: "D" }, { type: "FORM", id: "f", label: "F" }, { type: "constructor", id: "c", label: "C" }],
      expiresAt: "2027-01-01T00:00:00Z",
    });
    assert.deepEqual(v, {
      agentName: "demo", state: "UNCONFIGURED", confirmable: false, needsAuth: true,
      methods: [{ type: "oauth", id: "b", label: "B" }, { type: "deviceCode", id: "d", label: "D" }, { type: "form", id: "f", label: "F" }],
      method: null, expiresAt: "2027-01-01T00:00:00Z", detail: null,
    });
  });

  test("the document asks for the fields the view needs, and nothing that could carry a credential", () => {
    for (const f of ["agentName", "state", "methods", "type", "id", "label", "method", "expiresAt", "detail", "confirmable", "needsAuth"]) assert.ok(KUROCO_AGENT_AUTH_QUERY.includes(f), f);
    assert.ok(!/fields|secret|token|url|code\b/i.test(KUROCO_AGENT_AUTH_QUERY));
    assert.match(KUROCO_AGENT_AUTH_QUERY, /^query /);
  });
});

describe("kurocoAuthRefusalText", () => {
  test("every refusal has its own fixed line", () => {
    const all: KurocoAuthGateRefusal[] = ["unknown-agent", "unsupported", "bad-contract", "status-failed", "cancelled", "auth-failed", "host-unavailable", "not-authenticated"];
    const lines = all.map(kurocoAuthRefusalText);
    assert.equal(new Set(lines).size, all.length);
    for (const l of lines) assert.ok(l.length > 0);
  });
});
