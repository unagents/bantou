// 設計 L5（置き場の共通物の symlink）と L7（外す時の logout）。偽の既定の置き場と偽の実行 file だけを使う（本物の ~/.claude・~/.codex に触れない）。
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createNamedAgentStore, linkSharedEntries, SHARED_ENTRIES, type NamedAgentStore } from "../src/named-agents.js";
import { createAgentLoginManager, logoutArgs } from "../src/agent-login.js";

let dir: string;
let defClaude: string;
let defCodex: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "named-shared-"));
  defClaude = join(dir, "def-claude");
  defCodex = join(dir, "def-codex");
  await mkdir(defClaude);
  await mkdir(defCodex);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function store(extra: Partial<Parameters<typeof createNamedAgentStore>[0]> = {}): NamedAgentStore {
  let n = 0;
  return createNamedAgentStore({ dir: join(dir, "state"), defaultHomes: { claude: defClaude, codex: defCodex }, newId: () => `a-t${++n}`, check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "9.9.9" }), ...extra });
}

test("claude: 既定の側に在る物だけ張り、無い物は張らない。.claude.json 等は張らない", async () => {
  await mkdir(join(defClaude, "skills"));
  await writeFile(join(defClaude, "settings.json"), "{}");
  await writeFile(join(defClaude, ".claude.json"), "{}");
  await writeFile(join(defClaude, ".credentials.json"), "x");
  const s = store();
  const a = await s.create({ name: "c1", kind: "claude" });
  const h = (await s.ensureHome(a.id))!;
  assert.equal(await readlink(join(h, "skills")), join(defClaude, "skills"));
  assert.equal((await lstat(join(h, "settings.json"))).isSymbolicLink(), false); // M1・M2: settings.json は agent ごと（C3: 端末の写し。symlink にしない）
  assert.equal(existsSync(join(h, "commands")), false);
  assert.equal(existsSync(join(h, "projects")), false);
  assert.equal(existsSync(join(h, ".claude.json")), false);
  assert.equal(existsSync(join(h, ".credentials.json")), false);
  assert.equal((await stat(h)).mode & 0o777, 0o700);
});

test("起動のたび（launchFor）に、後で既定の側に出来た物の symlink を足す", async () => {
  const s = store();
  const a = await s.create({ name: "c1", kind: "claude" });
  const r1 = s.launchFor(a.id);
  assert.ok(r1 && !("error" in r1));
  const h = r1.env.CLAUDE_CONFIG_DIR!;
  assert.equal(existsSync(join(h, "projects")), false);
  await mkdir(join(defClaude, "projects"));
  await writeFile(join(defClaude, "CLAUDE.md"), "x");
  s.launchFor(a.id);
  assert.equal(await readlink(join(h, "projects")), join(defClaude, "projects"));
  assert.equal(await readlink(join(h, "CLAUDE.md")), join(defClaude, "CLAUDE.md"));
});

test("置き場に実体が在れば消さず上書きせず log に 1 行。正しい link は触らず、別を指す link は張り直す", async () => {
  for (const n of ["skills", "commands", "agents"]) await mkdir(join(defClaude, n));
  const h = join(dir, "home");
  await mkdir(h);
  await mkdir(join(h, "skills"));
  await writeFile(join(h, "skills", "mine"), "keep");
  await symlink(join(defClaude, "commands"), join(h, "commands"));
  const before = await lstat(join(h, "commands"));
  await mkdir(join(dir, "elsewhere"));
  await symlink(join(dir, "elsewhere"), join(h, "agents"));
  const logs: string[] = [];
  linkSharedEntries("claude", h, defClaude, (m) => logs.push(m));
  assert.equal((await lstat(join(h, "skills"))).isDirectory(), true);
  assert.equal(await readFile(join(h, "skills", "mine"), "utf8"), "keep");
  assert.equal(logs.filter((l) => l.includes("skills")).length, 1);
  assert.equal((await lstat(join(h, "commands"))).ino, before.ino);
  assert.equal(await readlink(join(h, "agents")), join(defClaude, "agents"));
  assert.equal(existsSync(join(dir, "elsewhere")), true);
});

test("codex: prompts・skills・AGENTS.md だけ。config.toml・sessions・sqlite・auth.json は張らない", async () => {
  assert.deepEqual([...SHARED_ENTRIES.codex], ["prompts", "skills", "AGENTS.md"]);
  assert.equal(SHARED_ENTRIES.claude.includes("settings.json"), false);
  for (const n of ["prompts", "skills", "sessions"]) await mkdir(join(defCodex, n));
  for (const n of ["AGENTS.md", "config.toml", "auth.json", "state_5.sqlite", "session_index.jsonl"]) await writeFile(join(defCodex, n), "x");
  const s = store();
  const a = await s.create({ name: "x1", kind: "codex" });
  const r = s.launchFor(a.id);
  assert.ok(r && !("error" in r));
  const h = r.env.CODEX_HOME!;
  for (const n of ["prompts", "skills", "AGENTS.md"]) assert.equal(await readlink(join(h, n)), join(defCodex, n));
  for (const n of ["config.toml", "sessions", "auth.json", "state_5.sqlite", "session_index.jsonl"]) assert.equal(existsSync(join(h, n)), false);
});

test("外す時は symlink だけ消え、既定の側の実体は無傷", async () => {
  await mkdir(join(defClaude, "projects"));
  await writeFile(join(defClaude, "projects", "rec.jsonl"), "keep");
  await writeFile(join(defClaude, "settings.json"), "{\"a\":1}");
  const s = store();
  const a = await s.create({ name: "c1", kind: "claude" });
  const h = (await s.ensureHome(a.id))!;
  assert.equal(existsSync(join(h, "projects", "rec.jsonl")), true);
  await s.remove(a.id);
  assert.equal(existsSync(h), false);
  assert.equal(await readFile(join(defClaude, "projects", "rec.jsonl"), "utf8"), "keep");
  assert.equal(await readFile(join(defClaude, "settings.json"), "utf8"), "{\"a\":1}");
});

test("terminal の行は置き場なし（何も張らない）", async () => {
  await mkdir(join(dir, "state"), { recursive: true });
  await writeFile(join(dir, "state", "agents.json"), JSON.stringify({ version: 2, agents: ["claude", "codex"].map((k) => ({ id: k, name: k, kind: k, createdAt: "", home: "terminal", method: null })) }));
  await mkdir(join(defClaude, "skills"));
  const s = store();
  assert.equal(await s.ensureHome("claude"), null);
  assert.equal(s.launchFor("claude"), null);
  assert.equal(s.launchFor("codex"), null);
  assert.equal(existsSync(join(dir, "state", "agent-homes")), false);
});

// ---- L7 ----

async function fakeLogout(code: number): Promise<{ exe: string; out: string }> {
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true, mode: 0o700 });
  const out = join(dir, "calls.txt");
  const exe = join(bin, "fake-agent");
  await writeFile(exe, `#!/bin/sh\necho "$* CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR CODEX_HOME=$CODEX_HOME" >> '${out}'\nexit ${code}\n`);
  await chmod(exe, 0o755);
  return { exe, out };
}

function wired(exe: string): { s: NamedAgentStore } {
  // eslint-disable-next-line prefer-const
  let mgr: ReturnType<typeof createAgentLoginManager>;
  const s = store({ beforeRemoveHome: async (a, h) => { await mgr.logoutForRemoval(a, h); } });
  mgr = createAgentLoginManager({ store: s, dir: join(dir, "state"), baseEnv: { PATH: process.env.PATH ?? "", CLAUDE_CONFIG_DIR: defClaude, CODEX_HOME: defCodex }, defaultExecutable: () => exe });
  return { s };
}

test("外す時に logout が置き場の env で 1 回呼ばれる（claude: auth logout、codex: logout）", async () => {
  assert.deepEqual(logoutArgs("claude"), ["auth", "logout"]);
  assert.deepEqual(logoutArgs("codex"), ["logout"]);
  const { exe, out } = await fakeLogout(0);
  const { s } = wired(exe);
  const c = await s.create({ name: "c1", kind: "claude" });
  const x = await s.create({ name: "x1", kind: "codex", path: exe });
  const hc = (await s.ensureHome(c.id))!;
  const hx = (await s.ensureHome(x.id))!;
  await s.remove(c.id);
  await s.remove(x.id);
  const lines = (await readFile(out, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `auth logout CLAUDE_CONFIG_DIR=${hc} CODEX_HOME=${hc}`); // 両方を置き場に向ける
  // codex は CODEX_ の env を落として置き場だけを指す（claude の env も落とす）
  assert.equal(lines[1], `logout CLAUDE_CONFIG_DIR=${hx} CODEX_HOME=${hx}`);
  assert.ok(!lines.some((l) => l.includes(`CLAUDE_CONFIG_DIR=${defClaude}`) && l.startsWith("auth")));
});

test("logout が失敗しても外れる。置き場が無ければ流さない", async () => {
  const { exe, out } = await fakeLogout(3);
  const { s } = wired(exe);
  const a = await s.create({ name: "c1", kind: "claude" });
  await s.ensureHome(a.id);
  assert.equal(await s.remove(a.id), true);
  assert.equal((await s.get(a.id)), null);
  assert.equal((await readFile(out, "utf8")).trim().split("\n").length, 1);
  const b = await s.create({ name: "c2", kind: "claude" });
  await s.remove(b.id);
  assert.equal((await readFile(out, "utf8")).trim().split("\n").length, 1);
});

test("terminal の行には logout を流さない（外しても置き場・logout に触れない）", async () => {
  const { exe, out } = await fakeLogout(0);
  const mgr = createAgentLoginManager({ store: store(), dir: join(dir, "state"), defaultExecutable: () => exe });
  assert.equal(await mgr.logoutForRemoval({ id: "claude", name: "claude", kind: "claude", createdAt: "", home: "terminal" }, join(dir, "x")), null);
  assert.equal(await mgr.logoutForRemoval({ id: "a-z1", name: "z", kind: "claude", createdAt: "" }, ""), null);
  assert.equal(existsSync(out), false);
  await mkdir(join(dir, "state"), { recursive: true });
  await writeFile(join(dir, "state", "agents.json"), JSON.stringify({ version: 2, agents: [{ id: "claude", name: "claude", kind: "claude", createdAt: "", home: "terminal", method: null }] }));
  assert.equal(await store().remove("claude"), true);
  assert.equal(existsSync(out), false);
});

test("M1・M2: 前の版が張った settings.json・config.toml の link は外れ、既定の側の実体は無傷。置き場の実体は触らない", async () => {
  await writeFile(join(defClaude, "settings.json"), "{\"a\":1}");
  await writeFile(join(defCodex, "config.toml"), "x=1");
  await mkdir(join(defClaude, "skills"));
  const s = store();
  const c = await s.create({ name: "c1", kind: "claude" });
  const x = await s.create({ name: "x1", kind: "codex" });
  const hc = (await s.ensureHome(c.id))!;
  const hx = (await s.ensureHome(x.id))!;
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(join(defClaude, "settings.json"), join(hc, "settings.json"));
  await symlink(join(defCodex, "config.toml"), join(hx, "config.toml"));
  s.launchFor(c.id);
  s.launchFor(x.id);
  assert.equal(existsSync(join(hc, "settings.json")), false);
  assert.equal(existsSync(join(hx, "config.toml")), false);
  assert.equal(await readFile(join(defClaude, "settings.json"), "utf8"), "{\"a\":1}");
  assert.equal(await readFile(join(defCodex, "config.toml"), "utf8"), "x=1");
  assert.equal(await readlink(join(hc, "skills")), join(defClaude, "skills"));
  // 置き場の実体は触らない
  await writeFile(join(hc, "settings.json"), "{\"own\":1}");
  s.launchFor(c.id);
  assert.equal(await readFile(join(hc, "settings.json"), "utf8"), "{\"own\":1}");
});

test("W74 L1: 利用者が自分で張った別の先の settings.json・config.toml の symlink は外さない。realpath で既定の物と同じなら外す", async () => {
  await writeFile(join(defClaude, "settings.json"), "{\"a\":1}");
  await writeFile(join(defCodex, "config.toml"), "x=1");
  const own = join(dir, "own");
  await mkdir(own, { recursive: true });
  await writeFile(join(own, "settings.json"), "{\"own\":1}");
  await writeFile(join(own, "config.toml"), "own=1");
  const s = store();
  const c = await s.create({ name: "c1", kind: "claude" });
  const x = await s.create({ name: "x1", kind: "codex" });
  const hc = (await s.ensureHome(c.id))!;
  const hx = (await s.ensureHome(x.id))!;
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(join(own, "settings.json"), join(hc, "settings.json"));
  await symlink(join(own, "config.toml"), join(hx, "config.toml"));
  s.launchFor(c.id);
  s.launchFor(x.id);
  assert.equal(await readlink(join(hc, "settings.json")), join(own, "settings.json"));
  assert.equal(await readlink(join(hx, "config.toml")), join(own, "config.toml"));
  // 既定の物を別の道（親 dir の link）で指す物は、前の版の物として外す
  await rm(join(hc, "settings.json"));
  const alias = join(dir, "alias-claude");
  await symlink(defClaude, alias);
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(join(alias, "settings.json"), join(hc, "settings.json"));
  s.launchFor(c.id);
  assert.equal(existsSync(join(hc, "settings.json")), false);
  assert.equal(await readFile(join(defClaude, "settings.json"), "utf8"), "{\"a\":1}");
});

test("W77 L-c: 前の版の link の先が末尾の / 付きでも外す", async () => {
  await writeFile(join(defClaude, "settings.json"), "{\"a\":1}");
  const s = store();
  const c = await s.create({ name: "c1", kind: "claude" });
  const hc = (await s.ensureHome(c.id))!;
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(`${join(defClaude, "settings.json")}/`, join(hc, "settings.json"));
  s.launchFor(c.id);
  assert.equal(existsSync(join(hc, "settings.json")), false);
  assert.equal(await readFile(join(defClaude, "settings.json"), "utf8"), "{\"a\":1}");
});

test("W77 L-c: 既定の置き場が symlink で、前の版の link がその realpath の下の消えた物を指す時も外す", async () => {
  const alias = join(dir, "alias-claude");
  await symlink(defClaude, alias);
  const s = store({ defaultHomes: { claude: alias, codex: defCodex } });
  const c = await s.create({ name: "c1", kind: "claude" });
  const hc = (await s.ensureHome(c.id))!;
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(join(defClaude, "settings.json"), join(hc, "settings.json")); // 先は無い（壊れた link）
  s.launchFor(c.id);
  assert.equal((await lstat(join(hc, "settings.json")).catch(() => null)), null);
});

test("W77 L-c: 先が消えた前の版の link（既定の置き場の同じ名前）は外す。別の先の壊れた link は残す", async () => {
  const s = store();
  const c = await s.create({ name: "c1", kind: "claude" });
  const hc = (await s.ensureHome(c.id))!;
  await rm(join(hc, "settings.json"), { force: true }); // 新しい行の写し（C3）を外してから、前の版の link を再現する
  await symlink(join(defClaude, "settings.json"), join(hc, "settings.json"));
  const x = await s.create({ name: "x1", kind: "codex" });
  const hx = (await s.ensureHome(x.id))!;
  await symlink(join(dir, "gone", "config.toml"), join(hx, "config.toml"));
  s.launchFor(c.id);
  s.launchFor(x.id);
  assert.equal((await lstat(join(hc, "settings.json")).catch(() => null)), null);
  assert.equal(await readlink(join(hx, "config.toml")), join(dir, "gone", "config.toml"));
});

test("L5: 既定の置き場が agent-homes の下に在る時は張らずに log", async () => {
  const logs: string[] = [];
  const homes = join(dir, "state", "agent-homes");
  const inner = join(homes, "a-other");
  await mkdir(join(inner, "skills"), { recursive: true });
  const s = createNamedAgentStore({ dir: join(dir, "state"), defaultHomes: { claude: inner, codex: defCodex }, newId: () => "a-t1", check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "9.9.9" }), log: (m) => logs.push(m) });
  const a = await s.create({ name: "c1", kind: "claude" });
  const h = (await s.ensureHome(a.id))!;
  assert.equal(existsSync(join(h, "skills")), false);
  assert.ok(logs.some((m) => m.includes("置き場の下に在る")));
});

test("L4: id の形が合わない記録は、記録だけ外し置き場の外に何も起きない", async () => {
  const st = join(dir, "state");
  await mkdir(st, { recursive: true });
  const victim = join(dir, "victim");
  await mkdir(victim);
  await writeFile(join(victim, "keep"), "k");
  await writeFile(join(st, "agents.json"), JSON.stringify({ version: 1, agents: [{ id: "../../victim", name: "bad", kind: "claude", createdAt: "" }] }));
  let logoutCalled = false;
  const logs: string[] = [];
  const s = store({ beforeRemoveHome: async () => { logoutCalled = true; }, log: (m) => logs.push(m) });
  assert.ok((await s.list()).some((a) => a.id === "../../victim"));
  assert.equal(await s.remove("../../victim"), true);
  assert.equal(logoutCalled, false);
  assert.equal(await readFile(join(victim, "keep"), "utf8"), "k");
  assert.ok(logs.some((m) => m.includes("id が不正")));
  assert.equal((await s.list()).some((a) => a.id === "../../victim"), false);
});
