import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover, migrateRow, type SessionRow } from "../src/agent-delete-handover.js";
import { createNamedAgentStore } from "../src/named-agents.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "wiring-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const mk = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const row = (extra: object = {}): SessionRow => ({ name: "s1", path: "/w", permissionMode: "acceptEdits", createdAt: "x", conversationId: "c1", agentId: "a-1", ...extra });
const AT = "2026-12-20T00:00:00.000Z";

test("D24: 未割当は眠らせ wasSleeping を控え、再割当で元へ戻す（previousSessions は履歴専用）", () => {
  const un = migrateRow(row({ sleeping: false }), { agentId: "a-1", kind: "claude" }, null, AT);
  assert.equal(un.sleeping, true); assert.equal((un.unassignedBy as any).wasSleeping, false);
  assert.equal(un.conversationId, undefined); assert.equal(un.agentId, "a-1");
  const back = migrateRow(un, { agentId: "a-1", kind: "claude" }, { agentId: "a-2", kind: "claude", defaultModelId: "opus" }, AT);
  assert.equal(back.sleeping, undefined); assert.equal(back.unassignedBy, undefined);
  const un2 = migrateRow(row({ sleeping: true }), { agentId: "a-1", kind: "claude" }, null, AT);
  assert.equal((un2.unassignedBy as any).wasSleeping, true);
  assert.equal(migrateRow(un2, { agentId: "a-1", kind: "claude" }, { agentId: "a-2", kind: "claude" }, AT).sleeping, true);
});

test("D25: 移し先の既定モデルを modelId と agentConfig.model（実行の値）の両方へ明示して書く", () => {
  const r = migrateRow(row({ agentConfig: { model: "old", other: 1 } }), { agentId: "a-1", kind: "claude" }, { agentId: "a-2", kind: "claude", defaultModelId: "opus", defaultModelValue: "claude-opus-x" }, AT);
  assert.equal(r.modelId, "opus"); assert.deepEqual(r.agentConfig, { model: "claude-opus-x", other: 1 });
});

test("store.remove: handover を通る。使う session が在り確認なし = 断る / confirmed で移して外す。追加で未割当が戻る", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mk("a-1", "claude", "2026-01-01T00:00:00.000Z"), mk("a-2", "claude", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([row()]));
  const h = createAgentDeleteHandover({ dir });
  const store = createNamedAgentStore({ dir, sessionsUsing: () => ["s1"], handover: { estimate: (id) => h.estimate(id), remove: (id, e) => h.remove(id, e), assignUnassigned: (id) => h.assignUnassigned(id) }, check: async (_k, p) => ({ ok: true, resolvedPath: p }) as never });
  await assert.rejects(store.remove("a-1"), /使う session が在る/);
  assert.equal(await store.remove("a-1", { confirmed: true }), true);
  const s = JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"));
  assert.equal(s[0].agentId, "a-2");
  // 最後の 1 件 → 未割当 → 追加で戻る
  assert.equal(await store.remove("a-2", { confirmed: true }), true);
  const u = JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"));
  assert.equal(u[0].sleeping, true); assert.equal(u[0].unassignedBy.agentId, "a-2");
  await store.create({ name: "new", kind: "claude" });
  const b = JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"));
  assert.equal(b[0].unassignedBy, undefined); assert.notEqual(b[0].agentId, "a-2");
});

test("置き場の印: Center が作った置き場だけに付く", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [mk("a-1", "claude", "2026-01-01T00:00:00.000Z")] }));
  const store = createNamedAgentStore({ dir, defaultHomes: { claude: join(dir, "home") } });
  const d = await store.ensureHome("a-1");
  assert.equal(existsSync(join(d!, ".bantou-own-login")), true);
  await mkdir(join(dir, "agent-homes", "a-2"), { recursive: true });
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [mk("a-1", "claude", "x"), mk("a-2", "claude", "y")] }));
  await store.ensureHome("a-2");
  assert.equal(existsSync(join(dir, "agent-homes", "a-2", ".bantou-own-login")), false);
});

test("再開の引数を作る所（resumeOpts）は previousSessions を読まない", () => {
  const src = readFileSync(resolve(import.meta.dirname ?? ".", "..", "src", "sessions.ts"), "utf8");
  const line = src.split("\n").find((l) => l.includes("const resumeOpts"))!;
  assert.ok(line && !line.includes("previousSessions"));
  const uses = src.split("\n").filter((l) => l.includes("previousSessions") && !l.trim().startsWith("*") && !l.trim().startsWith("//"));
  assert.equal(uses.length, 1); // 型の宣言だけ
});
