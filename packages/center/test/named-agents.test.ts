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

test("既定の agent は file が無くても在り、file に書かれない。作成・重複・更新・削除", async () => {
  let n = 0;
  const users = new Map<string, string[]>();
  const store = createNamedAgentStore({ dir, newId: () => `a-${++n}`, check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "1.0.0" }), sessionsUsing: (id) => users.get(id) ?? [] });
  const list0 = await store.list();
  assert.deepEqual(list0.map((a) => [a.id, a.isDefault]), [["claude", true], ["codex", true]]);
  const a = await store.create({ name: "work", kind: "claude", path: "/opt/c/claude" });
  assert.equal(a.id, "a-1");
  await assert.rejects(store.create({ name: "work", kind: "codex" }), NamedAgentError);
  await assert.rejects(store.create({ name: "claude", kind: "codex" }), NamedAgentError);
  await assert.rejects(store.create({ name: "x", kind: "gemini" }), NamedAgentError);
  const saved = JSON.parse(await readFile(join(dir, "agents.json"), "utf8"));
  assert.deepEqual(saved.agents.map((x: { id: string }) => x.id), ["a-1"]);
  const u = await store.update("a-1", { name: "work2", clearPath: true });
  assert.equal(u.name, "work2");
  assert.equal(u.path, undefined);
  const d = await store.update("claude", { path: "/opt/c2/claude" });
  assert.equal(d.path, "/opt/c2/claude");
  await assert.rejects(store.update("claude", { name: "x" }), NamedAgentError);
  await assert.rejects(store.remove("claude"), /既定の agent は外せない/);
  users.set("a-1", ["s1"]);
  await assert.rejects(store.remove("a-1"), /s1/);
  users.clear();
  assert.equal(await store.remove("a-1"), true);
  assert.equal((await store.list()).length, 2);
});

test("path の検査に落ちたら保存しない", async () => {
  const store = createNamedAgentStore({ dir, check: async () => ({ ok: false, reason: "path の file が無い" }) });
  await assert.rejects(store.create({ name: "w", kind: "claude", path: "/no/such" }), /path の file が無い/);
  assert.equal((await store.list()).length, 2);
});

test("agent ごとの置き場は 0700。既定の agent は null", async () => {
  const store = createNamedAgentStore({ dir });
  assert.equal(await store.ensureHome("claude"), null);
  const h = await store.ensureHome("a-abc");
  assert.equal(h, join(dir, "agent-homes", "a-abc"));
  assert.equal((await stat(h!)).mode & 0o777, 0o700);
  await assert.rejects(store.ensureHome("../x"), NamedAgentError);
});

test("版の覚え: 同じ path は取り直さず、path が変わった時と refresh の時だけ取り直す。path 無しは null と理由", async () => {
  let calls = 0;
  let n = 0;
  const store = createNamedAgentStore({ dir, newId: () => `a-v${++n}`, check: async (k, p) => { calls++; return p.endsWith("bad") ? { ok: false, reason: "--version が失敗した" } : { ok: true, kind: k, resolvedPath: p, version: p.endsWith("2") ? "2.0.0" : "1.0.0" }; } });
  const a = await store.create({ name: "v", kind: "claude", path: "/opt/c1" });
  const base = calls;
  assert.deepEqual(await store.versionOf(a), { version: "1.0.0", versionReason: null });
  assert.deepEqual(await store.versionOf(a), { version: "1.0.0", versionReason: null });
  assert.equal(calls, base + 1);
  await store.versionOf(a, true);
  assert.equal(calls, base + 2);
  const b = await store.update(a.id, { path: "/opt/c2" });
  assert.deepEqual(await store.versionOf(b), { version: "2.0.0", versionReason: null });
  const def = (await store.get("claude"))!;
  assert.deepEqual(await store.versionOf(def), { version: null, versionReason: "既定の探し方の実行 file（版はここでは取らない）" });
  assert.deepEqual(await store.versionOf({ ...b, path: "/opt/bad" }), { version: null, versionReason: "--version が失敗した" });
});

test("launchFor: 既定・無い id は null。名前つきは path と置き場の env（0700 で作る）", async () => {
  const store = createNamedAgentStore({ dir, newId: () => "a-l1", check: async (k, p) => ({ ok: true, kind: k, resolvedPath: p, version: "1.0.0" }) });
  assert.equal(store.launchFor("claude"), null);
  assert.equal(store.launchFor("codex"), null);
  assert.equal(store.launchFor("a-none"), null);
  await store.create({ name: "cx", kind: "codex", path: "/opt/codex" });
  const l = store.launchFor("a-l1");
  const home = join(dir, "agent-homes", "a-l1");
  assert.deepEqual(l, { kind: "codex", executable: "/opt/codex", env: { CODEX_HOME: home } });
  assert.equal((await stat(home)).mode & 0o777, 0o700);
});
