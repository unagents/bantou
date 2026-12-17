import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { draftError, draftOf, emptyDraft, toCenterUpdate, toCreate, toUpdate } from "../composables/sessionInstructions";

describe("agentProvider の設定フォーム", () => {
  test("未設定・null は継承。明示した方式はフォームに残す", () => {
    assert.equal(emptyDraft().agentProvider, "");
    assert.equal(draftOf({}).agentProvider, "");
    assert.equal(draftOf({ agentProvider: null }).agentProvider, "");
    for (const agentProvider of ["claude", "jai"] as const) {
      assert.equal(draftOf({ agentProvider }).agentProvider, agentProvider);
      assert.equal(draftError({ ...emptyDraft(), agentProvider }), null);
    }
  });

  test("更新では継承を null にし、作成では未設定を省略する", () => {
    assert.equal(toUpdate(emptyDraft()).agentProvider, null);
    assert.equal(toCenterUpdate(emptyDraft()).agentProvider, null);
    assert.equal(Object.hasOwn(toCreate(emptyDraft()), "agentProvider"), false);
    for (const agentProvider of ["claude", "jai"] as const) {
      const draft = { ...emptyDraft(), agentProvider };
      assert.equal(toUpdate(draft).agentProvider, agentProvider);
      assert.equal(toCenterUpdate(draft).agentProvider, agentProvider);
      assert.equal(toCreate(draft).agentProvider, agentProvider);
    }
  });

  test("方式だけの変更では MCP・memory を更新しない。共通には servers を送らない", () => {
    const base = draftOf({
      agentProvider: "claude",
      mcpServers: { tools: { type: "http", url: "https://tools.example/mcp" } },
      memory: { type: "http", url: "https://memory.example/mcp" },
      servers: [],
    });
    const draft = { ...base, agentProvider: "jai" as const };
    const patch = toUpdate(draft, { base });
    assert.equal(patch.agentProvider, "jai");
    assert.deepEqual(patch.servers, []);
    assert.equal(Object.hasOwn(patch, "mcpServers"), false);
    assert.equal(Object.hasOwn(patch, "memory"), false);
    assert.equal(Object.hasOwn(toCenterUpdate(draft, { base }), "servers"), false);
    assert.equal(base.agentProvider, "claude");
  });

  test("保存済みの未知方式を暗黙に Claude・継承へ変換せず検証で止める", () => {
    const draft = draftOf(JSON.parse('{"agentProvider":"future-provider"}'));
    assert.equal(draft.agentProvider as string, "future-provider");
    assert.notEqual(draftError(draft), null);
  });
});
