import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { agentKindLabel, agentPathLabel, loginLabel, namedAgentChoices, namedAgentShown } from "../composables/namedAgents";

describe("namedAgents", () => {
  test("labels", () => {
    assert.equal(agentKindLabel("codex"), "Codex");
    assert.equal(agentPathLabel({ path: null, version: "1.2" }), "既定 · 1.2");
    assert.equal(agentPathLabel({ path: "/x/claude", version: null, versionReason: "起動できない" }), "/x/claude · 起動できない");
    assert.equal(loginLabel("UNKNOWN"), "確認できない");
  });
  test("choices carry the kind's availability", () => {
    const base = { path: null, version: null, login: "UNKNOWN" as const, sessions: [], sessionCount: 0, loginStatus: "UNAVAILABLE" as const, loginReason: null, loginExpiresAt: null, loginHome: "OWN" as const, loginMethod: null, checkedAt: null };
    const c = namedAgentChoices(
      [
        { ...base, id: "claude", name: "claude", kind: "claude", isDefault: true },
        { ...base, id: "a1", name: "work", kind: "codex", isDefault: false },
      ],
      (k) => (k === "codex" ? { ok: false, reason: "無い" } : { ok: true }),
    );
    assert.deepEqual(c.map((x) => x.label), ["claude（Claude）", "work（Codex）"]);
    assert.equal(c[1]!.disabled, true);
    assert.equal(c[1]!.description, "無い");
  });
  test("namedAgentShown: only a non-default named agent", () => {
    assert.equal(namedAgentShown({ agentId: "claude", agentName: "claude", agent: "claude" }), false);
    assert.equal(namedAgentShown({ agentId: "a1", agentName: "work", agent: "codex" }), true);
    assert.equal(namedAgentShown({}), false);
  });
});
