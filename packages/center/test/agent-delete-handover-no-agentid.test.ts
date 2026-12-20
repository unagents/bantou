// #11 / #13 AP11-10: agentId の無い古い claude の行（公開版が書いた物）を、削除と既定の変更で取りこぼさない。
// 「起動の時に使う定義」は、起動と同じ pickAgentRow（namedAgents.pickFor の中身）で解く。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover } from "../src/agent-delete-handover.js";
import { pickAgentRow } from "../src/named-agents.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "noagentid-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const mkA = (id: string, createdAt: string) => ({ id, name: id, kind: "claude", createdAt, home: "own", method: null, color: "indigo" });
const rd = (f: string): any => JSON.parse(readFileSync(join(dir, f), "utf8"));
async function seed(ids: string[], defaultAgentId: string) {
  const agents = ids.map((id, i) => mkA(id, `2026-0${i + 1}-01T00:00:00.000Z`));
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId, agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "old", path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", conversationId: "c-old" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
}
const handover = () => createAgentDeleteHandover({ dir, isRunning: () => false });
/** 起動の時と同じ引き方（file の今の定義と既定で）。起動の引数 = どの定義の置き場か（id）と、再開の id の有無。 */
function launchArgs() {
  const f = rd("agents.json");
  const row = rd("sessions.json").find((r: any) => r.name === "old");
  const p = pickAgentRow(f.agents, { agentId: row.agentId, agent: row.agent }, f.defaultAgentId ?? null);
  return { def: p.ok ? p.row.id : null, resumeId: row.conversationId ?? null, history: row.previousSessions ?? [] };
}
async function setDefault(id: string) { const f = rd("agents.json"); f.defaultAgentId = id; await writeFile(join(dir, "agents.json"), JSON.stringify(f)); }

// ---- id "claude" の定義 + 別の定義 ----
test("使っている定義（id = claude）を消す: 別の定義へ移り、旧い会話の id は再開に使わない", async () => {
  await seed(["claude", "b"], "claude");
  assert.deepEqual(launchArgs(), { def: "claude", resumeId: "c-old", history: [] });
  await handover().remove("claude");
  const a = launchArgs();
  assert.equal(a.def, "b");
  assert.equal(a.resumeId, null);
  assert.equal(a.history[0].providerSessionId, "c-old");
});
test("使っていない定義を消す: 使う定義も再開の id も変わらない", async () => {
  await seed(["claude", "b"], "claude");
  await handover().remove("b");
  assert.deepEqual(launchArgs(), { def: "claude", resumeId: "c-old", history: [] });
});
test("既定を替える: 使う定義も再開の id も変わらない", async () => {
  await seed(["claude", "b"], "claude");
  await setDefault("b");
  assert.deepEqual(launchArgs(), { def: "claude", resumeId: "c-old", history: [] });
});
test("既定を替えてから前の既定（使っている定義）を消す: 移り先は新しい既定、再開の id は使わない", async () => {
  await seed(["claude", "b"], "claude");
  await setDefault("b");
  await handover().remove("claude");
  const a = launchArgs();
  assert.equal(a.def, "b");
  assert.equal(a.resumeId, null);
});

// ---- id が claude でない 2 件（起動は決まらず、1 件に減ると残りへ決まってしまう） ----
test("claude の定義 2 件（id が claude でない）: どちらを消しても、残りの定義 + 旧い会話の id で起動しない", async () => {
  for (const del of ["a-1", "a-2"]) {
    await seed(["a-1", "a-2"], "a-1");
    assert.equal(launchArgs().def, null, "2 件の間は決まらない");
    await handover().remove(del);
    const a = launchArgs();
    assert.equal(a.resumeId, null, `${del} を消した後: 旧い会話の id で再開しない`);
    assert.equal(a.history[0]?.providerSessionId, "c-old", "履歴へ移る");
  }
});
test("claude の定義 3 件（id が claude でない）: 1 件消しても決まらないまま（動かさない）", async () => {
  await seed(["a-1", "a-2", "a-3"], "a-1");
  await handover().remove("a-3");
  assert.deepEqual(launchArgs(), { def: null, resumeId: "c-old", history: [] });
});
test("claude の定義 2 件（id が claude でない）: 既定を替えても行は変わらない", async () => {
  await seed(["a-1", "a-2"], "a-1");
  await setDefault("a-2");
  assert.deepEqual(launchArgs(), { def: null, resumeId: "c-old", history: [] });
});
test("claude の定義 2 件（id が claude でない）: 既定を替えてから前の既定を消しても、旧い会話の id で再開しない", async () => {
  await seed(["a-1", "a-2"], "a-1");
  await setDefault("a-2");
  await handover().remove("a-1");
  const a = launchArgs();
  assert.equal(a.def, "a-2");
  assert.equal(a.resumeId, null);
});
