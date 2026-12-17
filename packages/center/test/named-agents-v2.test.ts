import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createNamedAgentStore, NamedAgentError } from "../src/named-agents.js";
import { migrateAgentsV2 } from "../src/agents-migrate.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "named-v2-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const exists = (p: string) => access(p).then(() => true, () => false);
const readAgents = async () => JSON.parse(await readFile(join(dir, "agents.json"), "utf8")) as { version: number; agents: { id: string; name: string; home?: string; method?: unknown }[] };
const own = { id: "a-7k2q", name: "work-claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" };

/** 0.1.110 の読み手（claude・codex の行を捨てる）の写し。 */
function readV1(raw: string): { id: string }[] {
  const j = JSON.parse(raw) as { agents?: { id?: unknown; name?: unknown; kind?: unknown }[] };
  return (j.agents ?? []).filter((a) => a && typeof a.id === "string" && typeof a.name === "string" && (a.kind === "claude" || a.kind === "codex") && !["claude", "codex"].includes(a.id as string)) as { id: string }[];
}

// 利用者の Mac の形: v1 に own の claude が 1 つ、sessions.json に agentId の無い session が 13、codex の session は無い、codex の実行 file は在る
async function macFixture(): Promise<void> {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [own] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(Array.from({ length: 13 }, (_, i) => ({ name: `s${i}`, path: `/w/s${i}` }))));
}

test("T-M: 全く新しい環境は agents.json を作らない（一覧は 0 件）", async () => {
  assert.equal(migrateAgentsV2({ dir }), "fresh");
  assert.equal(await exists(join(dir, "agents.json")), false);
  assert.deepEqual(await createNamedAgentStore({ dir }).list(), []);
});

test("T-M: Mac の形の移行: claude(terminal) が足され、own の行は不変、codex は実行 file が在るので足される、bak が出来、2 回目は何もしない", async () => {
  await macFixture();
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => true }), "migrated");
  const j = await readAgents();
  assert.equal(j.version, 2);
  assert.deepEqual(j.agents.map((a) => [a.id, a.home ?? "own"]), [["claude", "terminal"], ["codex", "terminal"], ["a-7k2q", "own"]]);
  assert.deepEqual(j.agents.find((a) => a.id === "a-7k2q"), own);
  assert.equal(JSON.parse(await readFile(join(dir, "agents.json.v1.bak"), "utf8")).version, 1);
  const before = await readFile(join(dir, "agents.json"), "utf8");
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => true }), "already-v2");
  assert.equal(await readFile(join(dir, "agents.json"), "utf8"), before);
  // 一覧: isDefault は全行 false。session の記録は書き替えない
  const list = await createNamedAgentStore({ dir }).list();
  assert.deepEqual(list.map((a) => a.isDefault), [false, false, false]);
  assert.equal(JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")).length, 13);
});

test("T-M: codex は実行 file も codex の session も無ければ足さない／codex の session が在れば足す", async () => {
  await macFixture();
  migrateAgentsV2({ dir });
  assert.deepEqual((await readAgents()).agents.map((a) => a.id), ["claude", "a-7k2q"]);
  await rm(join(dir, "agents.json"));
  await rm(join(dir, "agents.json.v1.bak"), { force: true });
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ name: "x", path: "/x", agent: "codex" }]));
  migrateAgentsV2({ dir });
  assert.ok((await readAgents()).agents.some((a) => a.id === "codex"));
});

test("T-M: 名前「claude」が使われていたら claude の行は「claude (端末)」", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [{ ...own, name: "claude" }] }));
  migrateAgentsV2({ dir });
  const c = (await readAgents()).agents.find((a) => a.id === "claude")!;
  assert.equal(c.name, "claude (端末)");
});

test("T-M: 0.1.110 の読み手は claude・codex を捨て他の行を残す。0.1.110 が v1 に戻した後の再移行は own を印 file で復元し、元の行を増やさない", async () => {
  await macFixture();
  migrateAgentsV2({ dir, codexExecutableOk: () => true });
  assert.deepEqual(readV1(await readFile(join(dir, "agents.json"), "utf8")).map((a) => a.id), ["a-7k2q"]);
  // 0.1.110 が agent を足して version 1 で書き直す（claude・codex は捨てられている）
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [own] }));
  await mkdir(join(dir, "agent-homes", "claude"), { recursive: true });
  await writeFile(join(dir, "agent-homes", "claude", ".bantou-own-login"), "");
  assert.equal(migrateAgentsV2({ dir }), "migrated");
  const j = await readAgents();
  assert.equal(j.agents.find((a) => a.id === "claude")!.home, "own");
  assert.equal(j.agents.filter((a) => a.id === "a-7k2q").length, 1);
});

test("T-M: rename 前に落ちた模擬（tmp だけ残り agents.json は v1 のまま）でも次の起動で完了する", async () => {
  await macFixture();
  await writeFile(join(dir, "agents.json.123.deadbeef.tmp"), "{ partial");
  assert.equal(migrateAgentsV2({ dir }), "migrated");
  assert.equal((await readAgents()).version, 2);
});

test("T-H: 同列: claude・codex の行も update（名前・path）・remove が出来る。使う session が在る行は外せない。外した行は無い", async () => {
  await macFixture();
  migrateAgentsV2({ dir, codexExecutableOk: () => true });
  let used: string[] = [];
  const exe = join(dir, "codex-fake");
  await writeFile(exe, "#!/bin/sh\necho 'codex-cli 0.180.0'\n");
  await chmod(exe, 0o755);
  const store = createNamedAgentStore({ dir, sessionsUsing: () => used });
  assert.equal((await store.update("claude", { name: "main-claude" })).name, "main-claude");
  assert.equal((await store.update("codex", { path: exe })).path, exe);
  used = ["s1"];
  await assert.rejects(store.remove("claude"), (e: unknown) => e instanceof NamedAgentError && /session が在る/.test(e.message));
  used = [];
  assert.equal(await store.remove("claude"), true);
  assert.equal(await store.get("claude"), null);
  assert.deepEqual(store.launchFor("claude"), { error: "agent「claude」が見つからない。session の設定で agent を選び直す" });
});

test("T-H: 起動の計画: terminal の行（path 無し）は今の既定と同じ（null = env・実行 file・置き場を渡さない・置き場を作らない）。path 在りは実行 file だけ。own は置き場の env", async () => {
  await macFixture();
  migrateAgentsV2({ dir, codexExecutableOk: () => true });
  const store = createNamedAgentStore({ dir });
  assert.equal(store.launchFor("claude"), null);
  assert.equal(store.launchFor("codex"), null);
  assert.equal(await store.ensureHome("claude"), null);
  assert.equal(await exists(join(dir, "agent-homes", "claude")), false);
  const l = store.launchFor("a-7k2q") as { kind: string; env: Record<string, string> };
  assert.equal(l.kind, "claude");
  assert.equal(l.env.CLAUDE_CONFIG_DIR, join(dir, "agent-homes", "a-7k2q"));
  // terminal の行を外しても置き場・logout に触れない
  let logout = 0;
  const s2 = createNamedAgentStore({ dir, beforeRemoveHome: async () => { logout++; } });
  assert.equal(await s2.remove("claude"), true);
  assert.equal(logout, 0);
});

test("T-H: 行が 0 件でも store は落ちない（list は空・get は null・launchFor は理由つき）", async () => {
  const store = createNamedAgentStore({ dir });
  assert.deepEqual(await store.list(), []);
  assert.equal(store.getSync("claude"), null);
  assert.ok("error" in (store.launchFor("claude") as object));
});

test("F1-0111 2: 外した claude は、0.1.110 に戻して agent を足した後の移行で足し直されない。その id を使う session が在る時だけ足す", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [{ id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null }, { id: "a-1", name: "x", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "own", method: "token" }] }));
  const store = createNamedAgentStore({ dir, defaultHomes: { claude: join(dir, "h") }, check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "1" }) });
  await store.remove("claude");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "agents-removed.json"), "utf8")).removed, ["claude"]);
  // 0.1.110 に戻して agent を足した（version 1 になる）
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [{ id: "a-2", name: "y", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z" }] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "s", path: "/w", agentId: "a-2" }]));
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => false }), "migrated");
  assert.deepEqual((await readAgents()).agents.map((a) => a.id), ["a-2"]);
  // claude を使う session（agentId の無い記録）が在る時は足す
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "s", path: "/w" }]));
  assert.equal(migrateAgentsV2({ dir, codexExecutableOk: () => false }), "migrated");
  assert.deepEqual((await readAgents()).agents.map((a) => a.id), ["claude"]);
});
