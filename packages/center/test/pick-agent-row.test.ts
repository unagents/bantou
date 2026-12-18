import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_UNDECIDED_REASON, NO_AGENT_REASON, pickAgentRow, type NamedAgentRecord } from "../src/named-agents.js";
import { listAgents, setClaudeCheck, claudeExecutableProblem } from "../src/agents/registry.js";

const row = (id: string, kind: "claude" | "codex"): NamedAgentRecord => ({ id, name: id, kind, createdAt: "2026-01-01T00:00:00Z", home: "terminal" });

test("行 0 件は none（理由は center の設定 → エージェント で追加）", () => {
  const r = pickAgentRow([], { agent: "claude" });
  assert.deepEqual(r, { ok: false, why: "none", reason: NO_AGENT_REASON });
});
test("agentId が在ればその行だけ。無ければ missing", () => {
  const rows = [row("claude", "claude"), row("a-1", "claude")];
  assert.equal(pickAgentRow(rows, { agentId: "a-1" }).ok, true);
  const m = pickAgentRow(rows, { agentId: "a-zz" });
  assert.deepEqual(m, { ok: false, why: "missing", reason: AGENT_UNDECIDED_REASON });
});
test("agentId 無し: 種類と同じ id の行 → 種類の行が 1 件 → 決まらない", () => {
  const same = pickAgentRow([row("a-1", "claude"), row("claude", "claude")], { agent: "claude" });
  assert.ok(same.ok && same.row.id === "claude");
  const single = pickAgentRow([row("a-1", "codex"), row("a-2", "claude")], { agent: "codex" });
  assert.ok(single.ok && single.row.id === "a-1");
  const two = pickAgentRow([row("a-1", "claude"), row("a-2", "claude")], undefined);
  assert.ok(!two.ok && two.why === "undecided");
});
test("種類の指定が無い新規（統括）: 行が 1 件ならその行（codex でも）、2 件以上は種類の既定の引き方", () => {
  const one = pickAgentRow([row("codex", "codex")], { anyIfSingle: true });
  assert.ok(one.ok && one.row.id === "codex");
  const two = pickAgentRow([row("codex", "codex"), row("a-1", "codex")], { anyIfSingle: true });
  assert.ok(!two.ok);
});
test("古い画面の agent: claude は claude の行が無く codex だけなら決まらない", () => {
  assert.ok(!pickAgentRow([row("codex", "codex")], { agent: "claude" }).ok);
});
test("listAgents: claude は実行 file が無ければ available: false と理由", () => {
  try {
    setClaudeCheck(() => claudeExecutableProblem("/nonexistent/claude-fake"));
    const c = listAgents().find((a) => a.id === "claude")!;
    assert.equal(c.available, false);
    assert.match(c.reason ?? "", /見つからない/);
    setClaudeCheck(() => claudeExecutableProblem("/bin/sh"));
    assert.equal(listAgents().find((a) => a.id === "claude")!.available, true);
  } finally {
    setClaudeCheck(null);
  }
});
test("古い画面（agent も agentId も無い）: 行が複数で id claude の行も無ければ決まらない。id claude の行が在ればそれ。1 件だけならその行", () => {
  const rows = [row("a-1", "claude"), row("a-2", "codex")];
  assert.ok(!pickAgentRow(rows, { anyIfSingle: true }).ok);
  const ok = pickAgentRow([...rows, row("claude", "claude")], { anyIfSingle: true });
  assert.ok(ok.ok && ok.row.id === "claude");
  const one = pickAgentRow([row("a-1", "codex")], { anyIfSingle: true });
  assert.ok(one.ok && one.row.id === "a-1");
});
test("統括の道具: 名前で引く・1 件ならその行・複数は名前の一覧つきで断る・黙って claude の行を選ばない・0 件は none", () => {
  const rows = [row("claude", "claude"), row("a-2", "codex")];
  const byName = pickAgentRow(rows, { coordinator: { agentName: "a-2" } });
  assert.ok(byName.ok && byName.row.id === "a-2");
  const unknown = pickAgentRow(rows, { coordinator: { agentName: "zzz" } });
  assert.ok(!unknown.ok && unknown.why === "missing" && /claude（claude）/.test(unknown.reason) && /a-2（codex）/.test(unknown.reason));
  const multi = pickAgentRow(rows, { coordinator: {} });
  assert.ok(!multi.ok && multi.why === "undecided" && /決まらない/.test(multi.reason) && /a-2/.test(multi.reason));
  const one = pickAgentRow([row("codex", "codex")], { coordinator: {} });
  assert.ok(one.ok && one.row.id === "codex");
  assert.deepEqual(pickAgentRow([], { coordinator: {} }), { ok: false, why: "none", reason: NO_AGENT_REASON });
});
