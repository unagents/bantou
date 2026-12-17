import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loginView, agentsLoadOf } from "../composables/namedAgents";
import { agentMarkText, namedAgentOf, setNamedAgentCount } from "../composables/agentView";

const st = (loginStatus: any, loginReason: string | null = null, loginExpiresAt: number | null = null) => ({ loginStatus, loginReason, loginExpiresAt });

describe("U1 loginView (A.6)", () => {
  test("every state has a button; no 未確認", () => {
    for (const s of ["SIGNED_IN", "NEEDS_LOGIN", "CHECKING", "UNAVAILABLE", "IN_PROGRESS"]) {
      const v = loginView(st(s));
      assert.ok(v.button.length > 0);
      assert.ok(!v.text.includes("未確認"));
    }
  });
  test("texts and prominence", () => {
    assert.equal(loginView(st("SIGNED_IN")).text, "ログイン済み（操作は不要）");
    assert.equal(loginView(st("SIGNED_IN")).primary, false);
    assert.equal(loginView(st("NEEDS_LOGIN", "ログインしていない")).primary, true);
    assert.equal(loginView(st("NEEDS_LOGIN", "ログインしていない")).reason, "ログインしていない");
    assert.equal(loginView(st("CHECKING")).text, "確認中");
    assert.equal(loginView(st("IN_PROGRESS")).button, "続きを開く");
    assert.equal(loginView(st("UNAVAILABLE", "実行 file が見つからない")).reason, "実行 file が見つからない");
    assert.match(loginView(st("SIGNED_IN", null, Date.UTC(2027, 0, 15, 12))).reason ?? "", /月.*日まで/);
  });
});

describe("U1 list states", () => {
  test("0 rows is empty, not old", () => {
    assert.equal(agentsLoadOf([]).kind, "empty");
  });
});

describe("U1 same-kind id rows (A.13-5)", () => {
  const s = { agent: "claude", agentId: "claude", agentName: "claude" };
  test("one row: quiet", () => {
    setNamedAgentCount(1);
    assert.equal(namedAgentOf(s), null);
    assert.equal(agentMarkText(s as never), null);
  });
  test("two or more: named in the same shape", () => {
    setNamedAgentCount(2);
    assert.equal(namedAgentOf(s), "claude");
    assert.equal(agentMarkText(s as never), "claude");
    setNamedAgentCount(0);
  });
});
