// #11 AP11-11: 画面が見せた見積りの要点と、削除の直列の中で取り直した見積りの照合。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover } from "../src/agent-delete-handover.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";

let dir: string;
beforeEach(async () => { const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp"); await mkdir(base, { recursive: true }); dir = await mkdtemp(join(base, "expected-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const mk = (id: string, createdAt: string) => ({ id, name: id, kind: "claude", createdAt, home: "own", method: null, color: "indigo" });
async function setup() {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mk("a-1", "2026-01-01T00:00:00.000Z"), mk("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "s1", path: "/w", permissionMode: "acceptEdits", createdAt: "x", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  const h = createAgentDeleteHandover({ dir });
  const namedAgents = createNamedAgentStore({ dir, sessionsUsing: () => ["s1"], handover: { estimate: (id) => h.estimate(id), remove: (id, e) => h.remove(id, e), assignUnassigned: (id) => h.assignUnassigned(id) }, check: async (_k, p) => ({ ok: true, resolvedPath: p }) as never });
  return { services: { namedAgents } as never, call: (args: object) => (mutationResolvers.deleteNamedAgentWithHandover as any)({}, { id: "a-2", confirmed: true, ...args }, { services: { namedAgents } }) };
}
const ids = () => JSON.parse(readFileSync(join(dir, "agents.json"), "utf8")).agents.map((a: any) => a.id);
const view = { targetAgentId: "a-1", targetModelId: null, willBeUnassigned: false, movingCount: 1, deferredCount: 0 };

test("移行先が違う見積りは実行せず、新しい見積りを返す", async () => {
  const t = await setup();
  const r = await t.call({ expected: { ...view, targetAgentId: "a-9" } });
  assert.equal(r.executed, false); assert.equal(r.removed, false);
  assert.equal(r.estimate.newDefaultId, "a-1");
  assert.deepEqual(ids(), ["a-1", "a-2"]);
});
test("未割当になるかが違う見積りは実行しない", async () => {
  const t = await setup();
  const r = await t.call({ expected: { ...view, willBeUnassigned: true } });
  assert.equal(r.executed, false); assert.deepEqual(ids(), ["a-1", "a-2"]);
});
test("要点が同じなら実行し、数だけ違えば実際の数を返す", async () => {
  const t = await setup();
  const r = await t.call({ expected: { ...view, movingCount: 5 } });
  assert.equal(r.executed, true); assert.equal(r.removed, true);
  assert.equal(r.movedCount, 1);
  assert.ok(r.differences.length > 0);
  assert.deepEqual(ids(), ["a-1"]);
});
test("expected が無く使う session が在れば断る", async () => {
  const t = await setup();
  await assert.rejects(t.call({}), /使う session が在る|OPERATION_FAILED|失敗/i);
  assert.deepEqual(ids(), ["a-1", "a-2"]);
});
