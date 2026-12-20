// #11 AP11-12: 別々の定義を消す 2 つの削除を重ねても、それぞれの呼び出しが自分の結果（移した数・移行先）を受け取る。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover } from "../src/agent-delete-handover.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";

let dir: string;
beforeEach(async () => { const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp"); await mkdir(base, { recursive: true }); dir = await mkdtemp(join(base, "concurrent-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const mk = (id: string, createdAt: string) => ({ id, name: id, kind: "claude", createdAt, home: "own", method: null, color: "indigo" });
const sess = (name: string, agentId: string) => ({ name, path: "/w", permissionMode: "acceptEdits", createdAt: "x", agentId });

test("別々の定義を消す 2 つの削除を重ねても、返り値の数・移行先が混ざらない", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mk("a-1", "2026-01-01T00:00:00.000Z"), mk("a-2", "2026-02-01T00:00:00.000Z"), mk("a-3", "2026-03-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([sess("s1", "a-2"), sess("t1", "a-3"), sess("t2", "a-3"), sess("t3", "a-3")]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  const h = createAgentDeleteHandover({ dir });
  const using = (id: string): string[] => JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")).filter((r: any) => r.agentId === id).map((r: any) => r.name);
  const namedAgents = createNamedAgentStore({ dir, sessionsUsing: using, handover: { estimate: (id) => h.estimate(id), remove: (id, e) => h.remove(id, e), assignUnassigned: (id) => h.assignUnassigned(id) }, check: async (_k: unknown, p: string) => ({ ok: true, resolvedPath: p }) as never });
  const call = (id: string, movingCount: number) => (mutationResolvers.deleteNamedAgentWithHandover as any)({}, { id, confirmed: true, expected: { targetAgentId: "a-1", targetModelId: null, willBeUnassigned: false, movingCount, deferredCount: 0 } }, { services: { namedAgents } });
  const [r2, r3] = await Promise.all([call("a-2", 1), call("a-3", 3)]);
  assert.equal(r2.executed, true); assert.equal(r2.removed, true); assert.equal(r2.movedCount, 1);
  assert.equal(r3.executed, true); assert.equal(r3.removed, true); assert.equal(r3.movedCount, 3);
  assert.equal(r2.estimate.newDefaultId, "a-1"); assert.equal(r3.estimate.newDefaultId, "a-1");
  assert.deepEqual(r2.differences, []); assert.deepEqual(r3.differences, []);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "agents.json"), "utf8")).agents.map((a: any) => a.id), ["a-1"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")).map((r: any) => [r.name, r.agentId]), [["s1", "a-1"], ["t1", "a-1"], ["t2", "a-1"], ["t3", "a-1"]]);
});
