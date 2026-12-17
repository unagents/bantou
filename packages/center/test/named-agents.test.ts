import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { checkExecutable, createNamedAgentStore, NamedAgentError, validateName } from "../src/named-agents.js";

// 一時物は package の中（/tmp を使わない）。
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "named-agents-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** 0.1.111: 前の「既定の 2 つ」の代わり。claude・codex が端末のログインの普通の行として在る（移行の後の形）。 */
async function seedTerminalRows(d: string): Promise<void> {
  await mkdir(d, { recursive: true });
  const row = (k: string) => ({ id: k, name: k, kind: k, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null });
  await writeFile(join(d, "agents.json"), JSON.stringify({ version: 2, agents: [row("claude"), row("codex")] }));
}


async function fakeExe(name: string, out: string, mode = 0o755): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, `#!/bin/sh\necho '${out}'\n`);
  await chmod(p, mode);
  return p;
}

test("path の検査: 相対・存在しない・実行権なし・違う種類・shell の記号・古い版・正しい物", async () => {
  assert.equal((await checkExecutable("claude", "bin/claude")).ok, false);
  const missing = await checkExecutable("claude", join(dir, "nope"));
  assert.deepEqual(missing, { ok: false, reason: "path の file が無い" });
  const noexec = await fakeExe("claude-noexec", "2.1.337 (Claude Code)", 0o644);
  assert.deepEqual(await checkExecutable("claude", noexec), { ok: false, reason: "path の file に実行権が無い" });
  const codex = await fakeExe("codex", "codex-cli 0.180.0");
  const wrong = await checkExecutable("claude", codex);
  assert.equal(wrong.ok, false);
  assert.match((wrong as { reason: string }).reason, /claude の実行 file ではない/);
  const sym = await checkExecutable("claude", `${dir}/x;rm -rf y`);
  assert.equal(sym.ok, false);
  assert.equal((await checkExecutable("claude", `${dir}/$(id)`)).ok, false);
  const old = await fakeExe("codex-old", "codex-cli 0.100.0");
  assert.match((await checkExecutable("codex", old) as { reason: string }).reason, /版が古い/);
  const claude = await fakeExe("claude", "2.1.337 (Claude Code)");
  assert.deepEqual(await checkExecutable("claude", claude), { ok: true, kind: "claude", resolvedPath: claude, version: "2.1.337" });
  assert.deepEqual(await checkExecutable("codex", codex), { ok: true, kind: "codex", resolvedPath: codex, version: "0.180.0" });
});

test("名前の検査", () => {
  assert.equal(validateName("work-claude"), null);
  assert.notEqual(validateName(""), null);
  assert.notEqual(validateName(" a"), null);
  assert.notEqual(validateName("a".repeat(41)), null);
  assert.notEqual(validateName("a/b"), null);
});

test("claude・codex は端末のログインの普通の行。作成・重複・更新（名前・path）・削除", async () => {
  await seedTerminalRows(dir);
  let n = 0;
  const users = new Map<string, string[]>();
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => `a-${++n}`, check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "1.0.0" }), sessionsUsing: (id) => users.get(id) ?? [] });
  const list0 = await store.list();
  assert.deepEqual(list0.map((a) => [a.id, a.isDefault]), [["claude", false], ["codex", false]]);
  const a = await store.create({ name: "work", kind: "claude", path: "/opt/c/claude" });
  assert.equal(a.id, "a-1");
  await assert.rejects(store.create({ name: "work", kind: "codex" }), NamedAgentError);
  await assert.rejects(store.create({ name: "claude", kind: "codex" }), NamedAgentError);
  await assert.rejects(store.create({ name: "x", kind: "gemini" }), NamedAgentError);
  const saved = JSON.parse(await readFile(join(dir, "agents.json"), "utf8"));
  assert.deepEqual(saved.agents.map((x: { id: string }) => x.id), ["claude", "codex", "a-1"]);
  const u = await store.update("a-1", { name: "work2", clearPath: true });
  assert.equal(u.name, "work2");
  assert.equal(u.path, undefined);
  // claude の行も path・名前を変えられる（行は全部同列）。名前の重複は断る
  assert.equal((await store.update("claude", { path: "/opt/c2/claude" })).path, "/opt/c2/claude");
  assert.equal((await store.update("claude", { clearPath: true })).path, undefined);
  assert.equal((await store.update("claude", { name: "x" })).name, "x");
  await assert.rejects(store.update("codex", { name: "x" }), NamedAgentError);
  await store.update("claude", { name: "claude" });
  users.set("a-1", ["s1"]);
  await assert.rejects(store.remove("a-1"), /s1/);
  users.clear();
  assert.equal(await store.remove("a-1"), true);
  assert.equal((await store.list()).length, 2);
  // 使う session が在る claude の行は外せない
  users.set("claude", ["s2"]);
  assert.equal(await store.remove("codex"), true);
});

test("path の検査に落ちたら保存しない", async () => {
  await seedTerminalRows(dir);
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, check: async () => ({ ok: false, reason: "path の file が無い" }) });
  await assert.rejects(store.create({ name: "w", kind: "claude", path: "/no/such" }), /path の file が無い/);
  assert.equal((await store.list()).length, 2);
});

test("agent ごとの置き場は 0700。terminal の行は null（置き場を持たない）", async () => {
  await seedTerminalRows(dir);
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") } });
  assert.equal(await store.ensureHome("claude"), null);
  const h = await store.ensureHome("a-abc");
  assert.equal(h, join(dir, "agent-homes", "a-abc"));
  assert.equal((await stat(h!)).mode & 0o777, 0o700);
  await assert.rejects(store.ensureHome("../x"), NamedAgentError);
});

test("版の覚え: 同じ path は取り直さず、path が変わった時と refresh の時だけ取り直す。path 無しは null と理由", async () => {
  await seedTerminalRows(dir);
  let calls = 0;
  let n = 0;
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => `a-v${++n}`, check: async (k, p) => { calls++; return p.endsWith("bad") ? { ok: false, reason: "--version が失敗した" } : { ok: true, kind: k, resolvedPath: p, version: p.endsWith("2") ? "2.0.0" : "1.0.0" }; } });
  const a = await store.create({ name: "v", kind: "claude", path: "/opt/c1" });
  const base = calls;
  assert.deepEqual(await store.versionOf(a), { version: "1.0.0", versionReason: null, warning: null });
  assert.deepEqual(await store.versionOf(a), { version: "1.0.0", versionReason: null, warning: null });
  assert.equal(calls, base + 1);
  await store.versionOf(a, true);
  assert.equal(calls, base + 2);
  const b = await store.update(a.id, { path: "/opt/c2" });
  assert.deepEqual(await store.versionOf(b), { version: "2.0.0", versionReason: null, warning: null });
  const def = (await store.get("claude"))!;
  assert.deepEqual(await store.versionOf(def), { version: null, versionReason: "既定の探し方の実行 file（版はここでは取らない）" });
  assert.deepEqual(await store.versionOf({ ...b, path: "/opt/bad" }), { version: null, versionReason: "--version が失敗した", warning: null });
});

test("launchFor: terminal の行（path 無し）は null = 今の既定と同じ起動。無い id は理由。own の行は path と置き場の env（0700 で作る）", async () => {
  await seedTerminalRows(dir);
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => "a-l1", check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "1.0.0" }) });
  assert.equal(store.launchFor("claude"), null);
  assert.equal(store.launchFor("codex"), null);
  assert.deepEqual(store.launchFor("a-none"), { error: "agent「a-none」が見つからない。session の設定で agent を選び直す" });
  const exe = await fakeExe("codex-l", "codex-cli 0.180.0");
  await store.create({ name: "cx", kind: "codex", path: exe });
  const l = store.launchFor("a-l1");
  const home = join(dir, "agent-homes", "a-l1");
  assert.deepEqual(l, { kind: "codex", executable: exe, env: { CODEX_HOME: home } });
  assert.equal((await stat(home)).mode & 0o777, 0o700);
});

test("同時の create 10 個が全部保存され、答えが結果と合う。create と update・remove の同時", async () => {
  let n = 0;
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => `a-c${++n}`, check: async (k, p) => { await new Promise((r) => setTimeout(r, 5)); return { ok: true, kind: k, resolvedPath: p, version: "1.0.0" }; } });
  const rs = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => store.create({ name: `w${i}`, kind: "claude", path: `/opt/w${i}` })));
  assert.ok(rs.every((r) => r.status === "fulfilled"));
  const saved = JSON.parse(await readFile(join(dir, "agents.json"), "utf8"));
  assert.deepEqual(saved.agents.map((x: { name: string }) => x.name).sort(), Array.from({ length: 10 }, (_, i) => `w${i}`).sort());
  // 同じ名前の同時の create は 1 つだけ通り、通った物が残る
  const dup = await Promise.allSettled([store.create({ name: "same", kind: "claude" }), store.create({ name: "same", kind: "codex" }), store.create({ name: "same", kind: "claude" })]);
  const ok = dup.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>[];
  assert.equal(ok.length, 1);
  const after = await store.list();
  assert.deepEqual(after.filter((a) => a.name === "same").map((a) => a.id), [ok[0]!.value.id]);
  // create・update・remove の同時（id は呼んだ順に付くとは限らないので、名前で引く）
  const id0 = saved.agents.find((x: { name: string; id: string }) => x.name === "w0").id;
  const id1 = saved.agents.find((x: { name: string; id: string }) => x.name === "w1").id;
  const [c, u, d] = await Promise.allSettled([store.create({ name: "x1", kind: "codex" }), store.update(id0, { name: "w0b" }), store.remove(id1)]);
  assert.equal(c.status, "fulfilled"); assert.equal(u.status, "fulfilled"); assert.equal(d.status, "fulfilled");
  const names = (await store.list()).map((a) => a.name);
  assert.ok(names.includes("x1") && names.includes("w0b") && !names.includes("w1") && !names.includes("w0"));
});

test("launchFor: 起動の時の再検査（others の書き込み権・消えた file）は起こさない理由。保存するのは入れた path", async () => {
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => "a-q1" });
  const exe = await fakeExe("claude-q", "2.1.337 (Claude Code)");
  const { symlink } = await import("node:fs/promises");
  await symlink(exe, join(dir, "claude-link"));
  const a = await store.create({ name: "q", kind: "claude", path: join(dir, "claude-link") });
  assert.equal(a.path, join(dir, "claude-link"));
  await chmod(exe, 0o757);
  assert.match((store.launchFor("a-q1") as { error: string }).error, /others の書き込み権/);
  await rm(exe);
  assert.match((store.launchFor("a-q1") as { error: string }).error, /path の file が無い/);
});

test("壊れた agents.json: 起動は理由つきの error、一覧は error で上書きしない", async () => {
  await writeFile(join(dir, "agents.json"), "{broken");
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") } });
  assert.match((store.launchFor("a-x") as { error: string }).error, /agents.json が壊れている/);
  await assert.rejects(store.list(), /agents.json が壊れている/);
  await assert.rejects(store.create({ name: "n", kind: "claude" }), /agents.json が壊れている/);
  assert.equal(await readFile(join(dir, "agents.json"), "utf8"), "{broken");
});

test("symlink の先の差し替え（自動更新）: 入れた path を保存し、起動・版は新しい先。先が消えたら理由。親の dir が others 書き込み可なら断る", async () => {
  const { symlink, unlink } = await import("node:fs/promises");
  const vers = join(dir, "versions");
  await mkdir(vers, { recursive: true });
  const v1 = join(vers, "2.1.1");
  await writeFile(v1, "#!/bin/sh\necho '2.1.1 (Claude Code)'\n"); await chmod(v1, 0o755);
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  const link = join(bin, "claude");
  await symlink(v1, link);
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => "a-up1" });
  const a = await store.create({ name: "up", kind: "claude", path: link });
  assert.equal(a.path, link);
  assert.equal((store.launchFor("a-up1") as { executable: string }).executable, v1);
  assert.equal((await store.versionOf(a)).version, "2.1.1");
  // 自動更新: 新しい版を置き、symlink を差し替え、古い版を消す
  const v2 = join(vers, "2.1.2");
  await writeFile(v2, "#!/bin/sh\necho '2.1.2 (Claude Code)'\n"); await chmod(v2, 0o755);
  await unlink(link); await symlink(v2, link); await rm(v1);
  assert.equal((store.launchFor("a-up1") as { executable: string }).executable, v2);
  assert.equal((await store.versionOf(a)).version, "2.1.2");
  assert.equal((await store.get("a-up1"))?.path, link);
  // 先が消えたら起こさない
  await rm(v2);
  assert.match((store.launchFor("a-up1") as { error: string }).error, /path の file が無い/);
  // symlink の親の dir が others に書き込める時は断る（保存も起動も）
  await writeFile(v2, "#!/bin/sh\necho '2.1.2 (Claude Code)'\n"); await chmod(v2, 0o755);
  await chmod(bin, 0o777);
  try {
    assert.match((store.launchFor("a-up1") as { error: string }).error, /入れた path の親の dir に others の書き込み権/);
    await assert.rejects(store.create({ name: "up2", kind: "claude", path: link }), /入れた path の親の dir に others の書き込み権/);
  } finally { await chmod(bin, 0o755); }
});

test("realpath の先が保存された古い記録もそのまま動く", async () => {
  const exe = await fakeExe("claude-old-rec", "2.1.337 (Claude Code)");
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [{ id: "a-old1", name: "old", kind: "claude", path: exe, createdAt: "2026-01-01T00:00:00.000Z" }] }));
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") } });
  assert.equal((store.launchFor("a-old1") as { executable: string }).executable, exe);
});

test("group の書き込み権は断らず warning（検査の答えと一覧）", async () => {
  const gdir = join(dir, "gw");
  await mkdir(gdir);
  await chmod(gdir, 0o775);
  const exe = join(gdir, "claude");
  await writeFile(exe, "#!/bin/sh\necho '2.1.337 (Claude Code)'\n"); await chmod(exe, 0o755);
  const r = await checkExecutable("claude", exe);
  assert.equal(r.ok, true);
  assert.match((r as { warning?: string }).warning ?? "", /group の書き込み権/);
  const store = createNamedAgentStore({ dir: dir, defaultHomes: { claude: join(dir, "fake-home-claude"), codex: join(dir, "fake-home-codex") }, newId: () => "a-gw1" });
  const a = await store.create({ name: "gw", kind: "claude", path: exe });
  assert.match((await store.versionOf(a)).warning ?? "", /group の書き込み権/);
});
