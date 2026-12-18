import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentLoginManager, loginEnv, redactTail, ensureNoBrowser, TOO_MANY_LOGIN_STARTS, type AgentLoginManager, type AgentLoginTimings } from "../src/agent-login.js";
import { createNamedAgentStore, type NamedAgentStore } from "../src/named-agents.js";

// 一時物は package の中（/tmp を使わない）。偽の claude / codex は node の script。
let dir: string;
let mgr: AgentLoginManager | null = null;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "agent-login-"));
});
afterEach(async () => { await mgr?.shutdown(); mgr = null; await rm(dir, { recursive: true, force: true }); });

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path");
const home = process.env.CLAUDE_CONFIG_DIR; const mark = path.join(home, "logged-in");
const a = process.argv.slice(2).join(" ");
if (process.env.FAKE_ENV_OUT) fs.writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify(process.env));
if (a === "auth status --json") { let ok = fs.existsSync(mark); if (ok && process.env.FAKE_FLAKY) { const cf = path.join(home, "flaky-count"); const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, "utf8")) : 0; fs.writeFileSync(cf, String(n + 1)); if (n < Number(process.env.FAKE_FLAKY)) ok = false; } process.stdout.write(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
if (a === "auth login --claudeai") {
  if (process.env.FAKE_SILENT) { setInterval(() => {}, 1000); return; }
  if (process.env.FAKE_GRANDCHILD) { const c = require("child_process").spawn(process.execPath, ["-e", "fs=require('fs');fs.writeFileSync(process.argv[1], String(process.pid));setInterval(()=>{},1000)", process.env.FAKE_GRANDCHILD], { stdio: "ignore" }); }
  if (process.env.FAKE_NO_URL) process.stdout.write("Paste code here if prompted > "); else process.stdout.write("If the browser didn't open, visit:\\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\\nPaste code here if prompted > ");
  let buf = ""; process.stdin.on("data", (d) => { buf += d; if (buf.includes("\\n")) { const c = buf.trim(); if (c === "hang") return; if (c === "ok") { fs.writeFileSync(mark, "1"); process.stdout.write("Login successful\\n"); process.exit(0); } else { process.stdout.write("Invalid code\\n"); process.exit(1); } } });
  setInterval(() => {}, 1000); return;
}
process.exit(2);
`;
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path");
const home = process.env.CODEX_HOME; const mark = path.join(home, "logged-in");
const a = process.argv.slice(2).join(" ");
if (a === "login status") { const ok = fs.existsSync(mark); process.stdout.write(ok ? "Logged in\\n" : "Not logged in\\n"); process.exit(ok ? 0 : 1); }
if (a === "login --device-auth") {
  process.stdout.write("Open https://auth.openai.com/codex/device\\nEnter code: ABCD-12345\\n");
  const go = path.join(home, "approve"); const t = setInterval(() => { if (fs.existsSync(go)) { clearInterval(t); fs.writeFileSync(mark, "1"); process.exit(0); } }, 50);
  return;
}
process.exit(2);
`;

async function setup(timings: Partial<AgentLoginTimings> = {}, baseEnv: NodeJS.ProcessEnv = process.env): Promise<{ store: NamedAgentStore; claude: string; codex: string; m: AgentLoginManager }> {
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  // 拡張子の無い script は package の type に従うので、CommonJS にする
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  const cl = join(bin, "claude"); const cx = join(bin, "codex");
  await writeFile(cl, FAKE_CLAUDE); await chmod(cl, 0o755);
  await writeFile(cx, FAKE_CODEX); await chmod(cx, 0o755);
  { const row = (k: string) => ({ id: k, name: k, kind: k, createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null }); await (await import("node:fs/promises")).mkdir(join(dir, "center"), { recursive: true }); await (await import("node:fs/promises")).writeFile(join(dir, "center", "agents.json"), JSON.stringify({ version: 2, agents: [row("claude"), row("codex")] })); }
  let i = 0;
  const store = createNamedAgentStore({ dir: join(dir, "center"), defaultHomes: { claude: join(join(dir, "center"), "fake-home-claude"), codex: join(join(dir, "center"), "fake-home-codex") }, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never, newId: () => `a-${++i}` });
  const a1 = await store.create({ name: "c1", kind: "claude", path: cl });
  const a2 = await store.create({ name: "x1", kind: "codex", path: cx });
  const m = createAgentLoginManager({ store, dir: join(dir, "center"), baseEnv, timings: { killStepMs: 300, ...timings } });
  mgr = m;
  return { store, claude: a1.id, codex: a2.id, m };
}

async function until<T>(fn: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("until: 時間切れ"); await new Promise((r) => setTimeout(r, 20)); }
}

test("claude: URL を拾い、正しい code で succeeded。終わると URL が消え、覚えが OK", async () => {
  const { claude, m } = await setup();
  const v0 = await m.startAgentLogin(claude);
  assert.equal(v0.kind, "claude");
  assert.match(v0.attemptId, /^[0-9a-f]{32}$/);
  const v1 = await until(() => { const v = m.agentLoginAttempt(v0.attemptId); return v?.state === "waiting-code" ? v : null; });
  assert.equal(v1.loginUrl, "https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz");
  // login が動いている最中の一覧の値
  assert.equal(m.cachedAgentLogin(claude), "IN_PROGRESS");
  // 動いている間の start は同じ attempt を返す
  assert.equal((await m.startAgentLogin(claude)).attemptId, v0.attemptId);
  await m.submitAgentLoginCode(v0.attemptId, "ok");
  const v2 = await until(() => { const v = m.agentLoginAttempt(v0.attemptId); return v && v.state === "succeeded" ? v : null; });
  assert.equal(v2.loginUrl, null);
  assert.equal(m.cachedAgentLogin(claude), "OK");
  await assert.rejects(m.submitAgentLoginCode(v0.attemptId, "ok"));
});

test("claude: 違う code で failed（理由に URL は出ない）。不正な code の形は断る", async () => {
  const { claude, m } = await setup();
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await assert.rejects(m.submitAgentLoginCode(v0.attemptId, "bad code!"), /英数字/);
  await m.submitAgentLoginCode(v0.attemptId, "bad");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x?.state === "failed" ? x : null; });
  assert.match(v.reason ?? "", /コードが違う/);
  assert.doesNotMatch(v.reason ?? "", /https:/);
});

test("codex: URL と device code、承認で succeeded。code の送信は断る", async () => {
  const { codex, store, m } = await setup();
  const v0 = await m.startAgentLogin(codex);
  const v1 = await until(() => { const v = m.agentLoginAttempt(v0.attemptId); return v?.state === "waiting-device" ? v : null; });
  assert.equal(v1.loginUrl, "https://auth.openai.com/codex/device");
  assert.equal(v1.deviceCode, "ABCD-12345");
  await assert.rejects(m.submitAgentLoginCode(v0.attemptId, "x"), /codex/);
  const home = await store.ensureHome(codex);
  await writeFile(join(home!, "approve"), "1");
  const v2 = await until(() => { const v = m.agentLoginAttempt(v0.attemptId); return v?.state === "succeeded" ? v : null; });
  assert.equal(v2.deviceCode, null);
  assert.equal(v2.loginUrl, null);
});

test("取り消し: process group ごと止まり、孫が残らない", async () => {
  const gc = join(dir, "gc-pid");
  const { claude, m } = await setup({}, { ...process.env, FAKE_GRANDCHILD: gc });
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  const pid = Number(await until(() => existsSync(gc) && readFileSyncSafe(gc)));
  const v = await m.cancelAgentLogin(v0.attemptId);
  assert.equal(v.state, "cancelled");
  assert.equal(v.loginUrl, null);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test("時間切れ: 何も出さない login は timeout になり止まる", async () => {
  const { claude, m } = await setup({ claudeMs: 300 }, { ...process.env, FAKE_SILENT: "1" });
  const v0 = await m.startAgentLogin(claude);
  assert.equal(v0.state, "starting");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x?.state === "timeout" ? x : null; });
  assert.equal(v.reason, "時間切れ");
});

test("個別の上限: claude で URL も code 待ちの文も出なければ failed（認証の URL が出ない）", async () => {
  const { claude, m } = await setup({ urlMs: 300 }, { ...process.env, FAKE_SILENT: "1" });
  const v0 = await m.startAgentLogin(claude);
  assert.equal(m.cachedAgentLogin(claude), "IN_PROGRESS");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x?.state === "failed" ? x : null; });
  assert.equal(v.reason, "認証の URL が出ない");
  assert.equal(m.cachedAgentLogin(claude), "UNKNOWN");
});

test("個別の上限: URL が出れば URL の上限では止めない", async () => {
  // urlMs は偽の claude の起動（新しい file の初回は 200ms 前後かかる）より十分に長くし、
  // URL が出た後は開始から urlMs を確かに過ぎるまで待って、URL の上限で止まらない事を示す
  const urlMs = 2000;
  const { claude, m } = await setup({ urlMs });
  const t0 = Date.now();
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await new Promise((r) => setTimeout(r, Math.max(0, t0 + urlMs + 500 - Date.now())));
  assert.equal(m.agentLoginAttempt(v0.attemptId)?.state, "waiting-code");
});

test("個別の上限: code を入れてから process が終わらなければ止めて failed（認証の結果が出ない）", async () => {
  const { claude, m } = await setup({ verifyMs: 300 });
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await m.submitAgentLoginCode(v0.attemptId, "hang");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x?.state === "failed" ? x : null; });
  assert.equal(v.reason, "認証の結果が出ない");
});

test("env: CLAUDE_CONFIG_DIR と BROWSER が渡り、親の CLAUDE*・ANTHROPIC* は渡らない", async () => {
  const out = join(dir, "env.json");
  const { claude, store, m } = await setup({}, { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CODE_X: "1", ANTHROPIC_API_KEY: "secret", CLAUDE_CONFIG_DIR: "/nope", FAKE_ENV_OUT: out });
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  const env = JSON.parse(await readFile(out, "utf8")) as Record<string, string>;
  assert.equal(env.CLAUDE_CONFIG_DIR, await store.ensureHome(claude));
  assert.equal(env.CLAUDE_CODE_X, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.BROWSER, join(dir, "center", "bin", "bantou-no-browser"));
  const st = await stat(env.BROWSER);
  assert.equal(st.mode & 0o777, 0o700);
  assert.equal(await readFile(env.BROWSER, "utf8"), "#!/bin/sh\nexit 0\n");
  const cx = loginEnv("codex", { CODEX_X: "1", OPENAI_API_KEY: "k", CLAUDE_Y: "1", PATH: "p" }, "/h", "/b");
  assert.deepEqual(cx, { PATH: "p", CODEX_HOME: "/h", BROWSER: "/b" });
});

test("端末のログインの行（claude・codex）も login を始められる（C3）。10 秒の間隔と同時 2 つの上限", async () => {
  const { claude, codex, store, m } = await setup();
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await m.cancelAgentLogin(v0.attemptId);
  await assert.rejects(m.startAgentLogin(claude), /少し待って/);
  const a3 = await store.create({ name: "c2", kind: "claude", path: join(dir, "fake", "claude") });
  const a4 = await store.create({ name: "c3", kind: "claude", path: join(dir, "fake", "claude") });
  await m.startAgentLogin(codex);
  await m.startAgentLogin(a3.id);
  await assert.rejects(m.startAgentLogin(a4.id), /他の login/);
});

test("checkAgentLogin: NONE を覚え、60 秒の間は process を起こさない", async () => {
  const { claude, codex, store, m } = await setup();
  assert.equal(m.cachedAgentLogin(claude), "UNKNOWN");
  assert.equal(await m.checkAgentLogin(claude), "NONE");
  assert.equal(m.cachedAgentLogin(claude), "NONE");
  await writeFile(join((await store.ensureHome(claude))!, "logged-in"), "1");
  assert.equal(await m.checkAgentLogin(claude), "NONE"); // 覚え
  assert.equal(await m.checkAgentLogin(codex), "NONE");
  assert.equal(m.cachedAgentLogin("claude"), "UNKNOWN");
});

test("redactTail は URL・code・長い値を伏せる", () => {
  const r = redactTail("a\nvisit https://x.example/y?z\nABCD-12345 and sk-ant-aaaaaaaaaaaaaaaaaaaaaaaaaa\nInvalid code");
  assert.doesNotMatch(r, /https|ABCD-12345|sk-ant-a/);
  assert.match(r, /Invalid code/);
});

function readFileSyncSafe(p: string): string | false {
  try { const s = readFileSync(p, "utf8"); return s.length > 0 ? s : false; } catch { return false; }
}

test("L1: redactTail は 1 行の 2 つ目以降の code・小文字の code・scheme の無い URL も伏せる", () => {
  const r = redactTail("Enter ABCD-12345 or EFGH-67890\ncode abcd-efgh1\nvisit claude.ai/oauth/authorize?x=1", 3);
  assert.doesNotMatch(r, /ABCD-12345|EFGH-67890|abcd-efgh1|claude\.ai|oauth/);
  assert.match(r, /Enter \[code\] or \[code\]/);
  assert.match(r, /visit \[url\]/);
});

test("L3: loginEnv は BANTOU_*・messenger の token を除き、HOME・PATH・proxy・NODE_EXTRA_CA_CERTS は残す", () => {
  const e = loginEnv("claude", { BANTOU_X: "1", AGENT_MESSENGER_TOKEN: "t", CLAUDE_CODE_MESSAGING_TOKEN: "t", HOME: "/home/u", PATH: "p", HTTPS_PROXY: "x", NO_PROXY: "y", NODE_EXTRA_CA_CERTS: "/c" }, "/h", "/b");
  assert.deepEqual(e, { HOME: "/home/u", PATH: "p", HTTPS_PROXY: "x", NO_PROXY: "y", NODE_EXTRA_CA_CERTS: "/c", CLAUDE_CONFIG_DIR: "/h", BROWSER: "/b" });
});

test("M3: center 全体で 1 分に 6 回まで。越えたら断る", async () => {
  let n = 1_000_000;
  const { store, m: m0 } = await setup({ startIntervalMs: 0 });
  await m0.shutdown();
  const m = createAgentLoginManager({ store, dir: join(dir, "center"), baseEnv: process.env, now: () => n, timings: { killStepMs: 300, startIntervalMs: 0 } });
  mgr = m;
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) ids.push((await store.create({ name: `r${i}`, kind: "claude", path: join(dir, "fake", "claude") })).id);
  for (let i = 0; i < 6; i++) {
    const v = await m.startAgentLogin(ids[i]!);
    await m.cancelAgentLogin(v.attemptId);
    await until(() => m.agentLoginAttempt(v.attemptId)?.state === "cancelled");
  }
  await assert.rejects(m.startAgentLogin(ids[6]!), new RegExp(TOO_MANY_LOGIN_STARTS));
  n += 60_001;
  const v = await m.startAgentLogin(ids[6]!);
  await m.cancelAgentLogin(v.attemptId);
});

test("M3: 名前つきの agent は 50 個まで", async () => {
  let i = 0;
  const store = createNamedAgentStore({ dir: join(dir, "c50"), defaultHomes: { claude: join(dir, "c50", "dh"), codex: join(dir, "c50", "dx") }, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never, newId: () => `a-${++i}` });
  for (let k = 0; k < 50; k++) await store.create({ name: `n${k}`, kind: "claude" });
  await assert.rejects(store.create({ name: "n50", kind: "claude" }), /50 個まで/);
});

test("claude が code 待ちの文だけを出し URL を出さない時も waiting-code（loginUrl は null）", async () => {
  const { claude, m } = await setup({}, { ...process.env, FAKE_NO_URL: "1" });
  const v0 = await m.startAgentLogin(claude);
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x?.state === "waiting-code" ? x : null; });
  assert.equal(v.loginUrl, null);
  const r = await m.submitAgentLoginCode(v0.attemptId, "ok");
  assert.ok(["verifying", "succeeded"].includes(r.state));
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "succeeded");
});

test("logoutForRemoval: CLAUDE_CONFIG_DIR と CODEX_HOME の両方が置き場に向く", async () => {
  const out = join(dir, "env-logout.json");
  const { claude, store, m } = await setup({}, { PATH: process.env.PATH, HOME: process.env.HOME, CODEX_HOME: "/nope", FAKE_ENV_OUT: out });
  const home = (await store.ensureHome(claude))!;
  const rec = (await store.get(claude))!;
  await m.logoutForRemoval(rec, home);
  const env = JSON.parse(await readFile(out, "utf8")) as Record<string, string>;
  assert.equal(env.CLAUDE_CONFIG_DIR, home);
  assert.equal(env.CODEX_HOME, home);
});

test("ensureNoBrowser: bin dir の権限を 0700 に直し、symlink の file は作り直す", async () => {
  const d = join(dir, "nb");
  await mkdir(join(d, "bin"), { recursive: true, mode: 0o755 });
  await chmod(join(d, "bin"), 0o755);
  const other = join(dir, "other");
  await writeFile(other, "#!/bin/sh\nexit 0\n");
  await symlink(other, join(d, "bin", "bantou-no-browser"));
  const f = ensureNoBrowser(d);
  assert.equal((await stat(join(d, "bin"))).mode & 0o777, 0o700);
  assert.equal((await lstat(f)).isSymbolicLink(), false);
  assert.equal((await stat(other)).mode & 0o777, 0o644);
});

test("redactTail: hostile long lines finish fast and bare URLs are still hidden", () => {
  for (const s of ["a".repeat(100_000), "a.".repeat(50_000), "a://".repeat(25_000), "http://" + "b".repeat(100_000)]) {
    const t = performance.now();
    redactTail(s);
    assert.ok(performance.now() - t < 50, "slow");
  }
  assert.equal(redactTail("go to auth.example.com/device?x=1 now"), "go to [url] now");
  assert.equal(redactTail("Auth.Example.COM/x"), "[url]");
});

test("ブラウザのログインの後の確かめ: 1〜2 回目が false でも間を置いて確かめ直し、succeeded になる", async () => {
  const { claude, m } = await setup({ confirmGapMs: 20 }, { ...process.env, FAKE_FLAKY: "2" });
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await m.submitAgentLoginCode(v0.attemptId, "ok");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x && (x.state === "succeeded" || x.state === "failed") ? x : null; });
  assert.equal(v.state, "succeeded");
});

test("ブラウザのログインの後の確かめ: 確かめ直しても false なら failed（回数に上限）", async () => {
  const { claude, m } = await setup({ confirmGapMs: 20, confirmRetries: 2 }, { ...process.env, FAKE_FLAKY: "99" });
  const v0 = await m.startAgentLogin(claude);
  await until(() => m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await m.submitAgentLoginCode(v0.attemptId, "ok");
  const v = await until(() => { const x = m.agentLoginAttempt(v0.attemptId); return x && (x.state === "succeeded" || x.state === "failed") ? x : null; });
  assert.equal(v.state, "failed");
  const home = join(dir, "center", "agent-homes", claude);
  assert.equal(readFileSync(join(home, "flaky-count"), "utf8"), "3");
});
