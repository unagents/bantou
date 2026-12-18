import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { agentPollMs, loginView, agentsLoadOf, mergeAgentList, namedAgentChoices } from "../composables/namedAgents";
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

describe("the list without a re-read (A.5)", () => {
  const a = (id: string, loginStatus: any = "SIGNED_IN") => ({ id, name: id, kind: "claude", loginStatus }) as any;
  test("a change replaces the row in its place, a new agent goes to the end, a removed one goes away", () => {
    const list = [a("1"), a("2"), a("3")];
    const next = mergeAgentList(list, new Map([["2", a("2", "NEEDS_LOGIN")], ["3", null], ["9", a("9")], ["8", null]]));
    assert.deepEqual(next.map((x) => [x.id, x.loginStatus]), [["1", "SIGNED_IN"], ["2", "NEEDS_LOGIN"], ["9", "SIGNED_IN"]]);
    assert.equal(mergeAgentList(list, new Map()), list);
  });
  test("read again: never with the stream; every 3 s while a login is checked or going on; an old center otherwise not", () => {
    const off = { streaming: false, rejected: false }, old = { streaming: false, rejected: true };
    assert.equal(agentPollMs([a("1", "CHECKING")], { streaming: true, rejected: false }), null);
    assert.equal(agentPollMs([a("1"), a("2", "CHECKING")], old), 3000);
    assert.equal(agentPollMs([a("1", "IN_PROGRESS")], off), 3000);
    assert.equal(agentPollMs([a("1")], old), null);
    assert.equal(agentPollMs([a("1")], off), 15000);
    assert.equal(agentPollMs([], off), 15000);
    // right after a login the center may still list the state before it
    assert.equal(agentPollMs([a("1", "NEEDS_LOGIN")], { ...off, soon: true }), 1500);
    assert.equal(agentPollMs([a("1", "NEEDS_LOGIN")], { streaming: true, rejected: false, soon: true }), null);
  });
  test("the add dialog's choices: one that needs a login can be chosen and says so", () => {
    const [x, y, z] = namedAgentChoices([a("1"), a("2", "NEEDS_LOGIN"), { ...a("3"), kind: "codex" }], (k) => (k === "codex" ? { ok: false, reason: "実行 file が見つからない" } : { ok: true }));
    assert.deepEqual([x!.disabled, x!.description], [false, undefined]);
    assert.deepEqual([y!.disabled, y!.description], [false, "ログインが必要（center の設定 → エージェント）"]);
    assert.deepEqual([z!.disabled, z!.description], [true, "実行 file が見つからない"]);
  });
});
