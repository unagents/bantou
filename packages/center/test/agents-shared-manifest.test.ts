/** 共有 registry の manifest と、center の一覧の名前・能力が食い違わない事（AP8-S4b）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { listAgents, sharedRegistry } from "../src/agents/registry.js";

test("claude / codex の行は共有 manifest に在り、名前は codex が一致・claude は画面の値を保つ", () => {
  const rows = listAgents();
  for (const id of ["claude", "codex"]) {
    const m = sharedRegistry().manifest(id);
    const row = rows.find((r) => r.id === id)!;
    assert.equal(row.capabilities?.conversation, m.capabilities.interactive);
  }
  assert.equal(rows.find((r) => r.id === "codex")!.label, "Codex");
  assert.equal(rows.find((r) => r.id === "claude")!.label, "Claude");
});
