// 0.1.112: the icon colour of a session follows its agent's colour; the picker's palette; the default mark.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { AGENT_COLORS, AGENT_COLOR_DEFAULT, AGENT_COLOR_GONE, agentColorHex, nextAgentColor, sessionIconColor, setAgentColors } from "../composables/agentView";
import { namedAgentChoices } from "../composables/namedAgents";
import { M_SET_DEFAULT_AGENT, NAMED_AGENT_FIELDS, NAMED_AGENT_FIELDS_111, namedAgentDocs, S_NAMED_AGENT_CHANGED, S_NAMED_AGENT_CHANGED_111 } from "../api/graphql-docs";

describe("agent colours", () => {
  beforeEach(() => setAgentColors(null));
  test("eight colours; indigo is the icon's colour before 0.1.112", () => {
    assert.equal(AGENT_COLORS.length, 8);
    assert.equal(agentColorHex("indigo"), AGENT_COLOR_DEFAULT);
    assert.equal(new Set(AGENT_COLORS.map((c) => c.hex)).size, 8);
    assert.equal(agentColorHex("pink"), null);
  });
  test("a new row starts with a colour no row uses; all in use: round again", () => {
    assert.equal(nextAgentColor([]), "indigo");
    assert.equal(nextAgentColor(["indigo", "sky"]), "emerald");
    assert.equal(nextAgentColor(AGENT_COLORS.map((c) => c.name)), "indigo");
    assert.equal(nextAgentColor([...AGENT_COLORS.map((c) => c.name), "indigo"]), "sky");
  });
  test("the icon takes the agent's colour; grey when the agent is gone; purple before the list is known and on a 0.1.111 center", () => {
    assert.equal(sessionIconColor({ agentId: "a-1" }), AGENT_COLOR_DEFAULT);
    setAgentColors([{ id: "claude", color: "indigo" }, { id: "a-1", color: "rose" }]);
    assert.equal(sessionIconColor({ agentId: "a-1" }), agentColorHex("rose"));
    assert.equal(sessionIconColor({ agentId: "claude" }), AGENT_COLOR_DEFAULT);
    assert.equal(sessionIconColor({ agent: "claude" }), AGENT_COLOR_DEFAULT); // no agentId: the kind's id
    assert.equal(sessionIconColor({ agentId: "a-9" }), AGENT_COLOR_GONE);
    // a change (namedAgentChanged) is a new list
    setAgentColors([{ id: "claude", color: "indigo" }, { id: "a-1", color: "lime" }]);
    assert.equal(sessionIconColor({ agentId: "a-1" }), agentColorHex("lime"));
    // a 0.1.111 center: rows without colour
    setAgentColors([{ id: "claude" }, { id: "a-1" }]);
    assert.equal(sessionIconColor({ agentId: "a-1" }), AGENT_COLOR_DEFAULT);
  });
});

describe("documents across versions", () => {
  test("0.1.112 asks for colour and default; the 0.1.111 documents do not", () => {
    assert.ok(NAMED_AGENT_FIELDS.includes("color") && NAMED_AGENT_FIELDS.includes("isNewSessionDefault"));
    assert.ok(!NAMED_AGENT_FIELDS_111.includes("color") && !S_NAMED_AGENT_CHANGED_111.includes("color"));
    assert.ok(S_NAMED_AGENT_CHANGED.includes("isNewSessionDefault"));
    assert.ok(namedAgentDocs(NAMED_AGENT_FIELDS).M_UPDATE_NAMED_AGENT.includes("$color"));
    assert.ok(!namedAgentDocs(NAMED_AGENT_FIELDS_111).M_UPDATE_NAMED_AGENT.includes("color"));
    assert.ok(!namedAgentDocs(NAMED_AGENT_FIELDS_111).M_CREATE_NAMED_AGENT.includes("color"));
    assert.ok(M_SET_DEFAULT_AGENT.includes("setDefaultAgent"));
  });
  test("the add dialog marks the default in its choices", () => {
    const base = { name: "a", kind: "claude", loginStatus: "SIGNED_IN" } as never;
    const items = namedAgentChoices([{ ...(base as object), id: "x", isNewSessionDefault: true } as never, { ...(base as object), id: "y" } as never], () => ({ ok: true }));
    assert.equal(items[0]!.description, "新しい session の既定");
    assert.equal(items[1]!.description, undefined);
  });
  test("an unusable default keeps its mark and says why", () => {
    const row = { id: "x", name: "a", kind: "codex", loginStatus: "SIGNED_IN", isNewSessionDefault: true } as never;
    const items = namedAgentChoices([row], () => ({ ok: false, reason: "実行 file が見つからない" }));
    assert.equal(items[0]!.disabled, true);
    assert.equal(items[0]!.description, "実行 file が見つからない（新しい session の既定）");
  });
});
