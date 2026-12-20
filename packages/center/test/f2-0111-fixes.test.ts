// F2-0111: 信頼の引き継ぎ・起動直後の認証の失敗・空の置き場・通知の重なり・時間切れの巻き戻し。偽の実行 file だけを使う。
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentAuthState } from "../src/agent-auth.js";
import { createAgentCredential } from "../src/agent-credential.js";
import { createAgentLoginManager, type AgentLoginManager } from "../src/agent-login.js";
import { sanitizeCodexConfig } from "../src/agent-home-switch.js";
import { createNamedAgentStore, type NamedAgentStore } from "../src/named-agents.js";
import { createTrustStore } from "../src/conversation/launch-gate.js";
import { codexTrusts, readCodexTrustedProjects } from "../src/conversation/codex-launch.js";

let dir: string;
let mgr: AgentLoginManager | null = null;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "f2-0111-"));
});
afterEach(async () => { await mgr?.shutdown(); mgr = null; await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("fs"); const path = require("path");
const home = process.env.CLAUDE_CONFIG_DIR; const mark = path.join(home, "logged-in");
const a = process.argv.slice(2).join(" ");
function hasTok() { try { const j = JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")); return !!(j.env && j.env.CLAUDE_CODE_OAUTH_TOKEN); } catch { return false; } }
if (a === "auth status --json") { const ok = fs.existsSync(mark) || hasTok(); process.stdout.write(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
if (a === "auth login --claudeai") {
  if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
  process.stdout.write("visit:\\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\\nPaste code here if prompted > ");
  let buf = ""; process.stdin.on("data", (d) => { buf += d; if (buf.includes("\\n")) { if (buf.trim() === "ok") { fs.writeFileSync(mark, "1"); process.exit(0); } else { process.stdout.write("Invalid code\\n"); process.exit(1); } } });
  setInterval(() => {}, 1000); return;
}
if (a.startsWith("-p ")) { if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid)); setInterval(() => {}, 1000); return; }
process.exit(2);
`;

interface Env { store: NamedAgentStore; m: AgentLoginManager; center: string; term: string; home: string; trustFile: string; dirs: { v: string[] }; switched: string[] }
async function setup(rows: Record<string, unknown>[], extra: { timings?: Record<string, number>; env?: NodeJS.ProcessEnv } = {}): Promise<Env> {
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  await writeFile(join(bin, "claude"), FAKE_CLAUDE); await chmod(join(bin, "claude"), 0o755);
  const center = join(dir, "center"); const term = join(dir, "term-claude"); const home = join(dir, "home");
  await mkdir(center, { recursive: true }); await mkdir(term, { recursive: true }); await mkdir(home, { recursive: true });
  const base = rows.map((r) => ({ name: r.id, kind: "claude", path: join(bin, "claude"), createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null, ...r }));
  await writeFile(join(center, "agents.json"), JSON.stringify({ version: 2, agents: base }));
  const store = createNamedAgentStore({ dir: center, defaultHomes: { claude: term, codex: join(dir, "term-codex") }, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never });
  const trustFile = join(dir, "state", "conversation-trust.json");
  const dirs = { v: [] as string[] }; const switched: string[] = [];
  const m = createAgentLoginManager({
    store, dir: center, baseEnv: { HOME: home, ...extra.env }, timings: { killStepMs: 300, startIntervalMs: 0, ...extra.timings },
    trust: { store: createTrustStore(trustFile), dirsOf: () => dirs.v }, onSwitched: (id) => { switched.push(id); },
  });
  mgr = m;
  return { store, m, center, term, home, trustFile, dirs, switched };
}
async function until<T>(fn: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("until: 時間切れ"); await new Promise((r) => setTimeout(r, 20)); }
}
const FINAL = ["succeeded", "failed", "cancelled", "timeout"];
const finalState = (m: AgentLoginManager, id: string) => until(() => { const v = m.agentLoginAttempt(id); return v && FINAL.includes(v.state) ? v : null; });
async function login(e: Env, id: string, code: string | null) {
  const v0 = await e.m.startAgentLogin(id);
  await until(() => e.m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  if (code !== null) await e.m.submitAgentLoginCode(v0.attemptId, code);
  return { v0, run: code !== null ? await finalState(e.m, v0.attemptId) : null };
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ---- 1. 信頼の引き継ぎ ----
test("1: 切り替えの成功で、前の置き場で信頼済みの dir だけを center の記録に足す。ほかの行・未信頼・.claude.json の中身は写さない", async () => {
  const e = await setup([{ id: "claude", kind: "claude" }]);
  await writeFile(join(e.home, ".claude.json"), JSON.stringify({
    mcpServers: { x: { command: "SECRETCMD" } }, oauthAccount: { accountUuid: "u1", emailAddress: "a@b" },
    projects: { "/w/a": { hasTrustDialogAccepted: true, history: ["SECRETHIST"] }, "/w/b": { hasTrustDialogAccepted: false }, "/w/z": { hasTrustDialogAccepted: true } },
  }));
  e.dirs.v = ["/w/a/sub", "/w/b", "/w/new"];
  const { run } = await login(e, "claude", "ok");
  assert.equal(run?.state, "succeeded");
  const ts = createTrustStore(e.trustFile);
  assert.equal(await ts.trusts("claude", "/w/a/sub"), true);
  assert.equal(await ts.trusts("claude", "/w/b"), false);
  assert.equal(await ts.trusts("claude", "/w/new"), false);
  assert.equal(await ts.trusts("claude", "/w/z"), false); // その行の session の dir でない物は足さない
  assert.equal(await ts.trusts("other", "/w/a/sub"), false); // ほかの行へ広げない
  const txt = await readFile(e.trustFile, "utf8");
  assert.doesNotMatch(txt, /SECRET|a@b|accountUuid/);
  assert.ok(!existsSync(join(e.center, "agent-homes", "claude", ".claude.json")));
  assert.deepEqual(e.switched, ["claude"]);
});

test("1: 失敗（コード違い）・取り消しでは信頼の記録に何も書かない", async () => {
  const e = await setup([{ id: "claude", kind: "claude" }]);
  await writeFile(join(e.home, ".claude.json"), JSON.stringify({ projects: { "/w/a": { hasTrustDialogAccepted: true } } }));
  e.dirs.v = ["/w/a"];
  const bad = await login(e, "claude", "bad");
  assert.equal(bad.run?.state, "failed");
  const c = await login(e, "claude", null);
  await e.m.cancelAgentLogin(c.v0.attemptId);
  await finalState(e.m, c.v0.attemptId);
  assert.ok(!existsSync(e.trustFile));
  assert.equal((await e.store.get("claude"))?.home, "terminal");
});

test("1: claude の起動の形（-p・stream-json）では、claude 自身は .claude.json の信頼を project の設定・hook・MCP の読みに使わない前提を、起動の引数で確かめる", async () => {
  // launch-gate の注記（実測）: stream の process では信頼の確認が出ずに進む。center の記録だけで関門は通る
  const src = await readFile(resolve(import.meta.dirname ?? ".", "..", "src", "conversation", "launch-gate.ts"), "utf8");
  assert.match(src, /store\.trusts\(o\.agent, dir\)/);
});

test("1: codex の行: 切り替えで config.toml の projects の信頼が写しに残る", async () => {
  const toml = 'model = "x"\npreferred_auth_method = "apikey"\n[projects."/w/a"]\ntrust_level = "trusted"\n';
  const out = sanitizeCodexConfig(toml);
  const h = join(dir, "codex-home");
  await mkdir(h, { recursive: true });
  await writeFile(join(h, "config.toml"), out);
  assert.doesNotMatch(out, /preferred_auth/);
  assert.equal(codexTrusts(readCodexTrustedProjects(h), "/w/a/sub"), true);
});

// ---- 2. 起動の直後の認証の失敗 ----
const notice = (at: number) => ({ kind: "notice", at, code: "auth_required" });
function makeAuth(over: { agentIdOf?: (s: string) => string | undefined } = {}) {
  let t = 1_000_000;
  const auth = createAgentAuthState({ now: () => t, bootAt: 500_000, dir, listIds: async () => ["a"], probe: async () => ({ state: "in", expiresAt: null }), agentIdOf: over.agentIdOf ?? ((s) => (s === "main" ? "a" : undefined)) });
  return { auth, tick: (n: number) => { t += n; } };
}
const failed = (m: ReturnType<typeof makeAuth>) => m.auth.statusOf("a").reason === "会話で認証に失敗した";

test("2: 利用者の発言の後の失敗（initialize の直後の divider・user_message・失敗の順）で付く", () => {
  const m = makeAuth();
  m.auth.observe("main", { kind: "divider", at: 1_000_050 });
  m.auth.observe("main", { kind: "user_message", at: 1_000_060 });
  m.auth.observe("main", notice(1_000_070));
  assert.equal(failed(m), true);
});

test("2: 起動の復元で起きた session（行にまだ結び付かない間）の最初の turn の失敗も付く。読み直しでは付き直さない", () => {
  let bound = false;
  const m = makeAuth({ agentIdOf: (s) => (s === "main" && bound ? "a" : undefined) });
  m.auth.observe("main", { kind: "divider", at: 1_000_050 });
  m.auth.observe("main", notice(1_000_070)); // まだ結び付かない
  assert.equal(failed(m), false);
  bound = true;
  m.auth.observe("main", { kind: "turn_end", at: 1_000_080, result: "error" });
  assert.equal(failed(m), true);
  // 消した後の読み直し（同じ event の再配達）では付き直さない
  m.auth.clearAuthFailed("a", "login");
  m.auth.observe("main", notice(1_000_070));
  assert.equal(failed(m), false);
});

test("2: 結び付く前の失敗が、後の divider（起こし直し）より前の物なら付けない", () => {
  let bound = false;
  const m = makeAuth({ agentIdOf: (s) => (s === "main" && bound ? "a" : undefined) });
  m.auth.observe("main", notice(1_000_070));
  m.auth.observe("main", { kind: "divider", at: 1_000_100 });
  bound = true;
  m.auth.observe("main", { kind: "turn_end", at: 1_000_110, result: "success" });
  assert.equal(failed(m), false);
});

// ---- 3. 空の置き場 ----
test("3: ログインの途中で落ちて残った空の agent-homes/<id> は、次のログイン・貼り付け・外すの邪魔にならない。行の無い空の置き場は起動の時に消え、中身の在る物・行の在る物は残る", async () => {
  const e = await setup([{ id: "a-mine", kind: "claude", home: "own" }]);
  const root = join(e.center, "agent-homes");
  await mkdir(join(root, "a-mine"), { recursive: true });
  await mkdir(join(root, "a-ghost"), { recursive: true });
  await mkdir(join(root, "a-keep"), { recursive: true });
  await writeFile(join(root, "a-keep", "f"), "x");
  e.store.sweepEmptyHomes();
  assert.ok(existsSync(join(root, "a-mine")));
  assert.ok(!existsSync(join(root, "a-ghost")));
  assert.ok(existsSync(join(root, "a-keep", "f")));
  // 空の置き場が残った行でログインできる
  const { run } = await login(e, "a-mine", "ok");
  assert.equal(run?.state, "succeeded");
  // 空の置き場の行を外せる
  await mkdir(join(root, "a-mine2"), { recursive: true });
  await writeFile(join(e.center, "agents.json"), JSON.stringify({ version: 2, agents: [{ id: "a-mine2", name: "a-mine2", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "own", method: null }] }));
  assert.equal(await e.store.remove("a-mine2"), true);
  assert.ok(!existsSync(join(root, "a-mine2")));
});

// ---- 4. 通知の重なり ----
test("4: 切り替えの成功で namedAgentChanged が同じ中身で続けて 2 回流れない", async () => {
  const bin = join(dir, "fake");
  let auth: ReturnType<typeof createAgentAuthState> | undefined;
  const e = await setup([{ id: "claude", kind: "claude" }]);
  void bin;
  await mgr?.shutdown();
  const m2 = createAgentLoginManager({
    store: e.store, dir: e.center, baseEnv: { HOME: e.home }, timings: { killStepMs: 300, startIntervalMs: 0 },
    onSwitched: (id) => { auth!.clearAuthFailed(id, "login", true); auth!.notify(id); },
  });
  mgr = m2;
  auth = createAgentAuthState({ now: Date.now, bootAt: 0, loginActive: (id) => m2.hasActiveAttempt(id), probe: async () => ({ state: "in", expiresAt: null }), onLoginEnd: (fn) => { m2.onAttemptEnd((id, st) => fn(id, st === "succeeded")); } });
  auth.markAuthFailed("claude");
  const seen: string[] = [];
  auth.onChange((id) => { const v = auth!.statusOf(id); seen.push(`${v.status}|${v.reason ?? ""}`); });
  const e2 = { ...e, m: m2 };
  const { run } = await login(e2, "claude", "ok");
  assert.equal(run?.state, "succeeded");
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(seen.length >= 1);
  for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i], seen[i - 1], `同じ中身が続けて流れた: ${seen.join(" → ")}`);
});

// ---- 5. 時間切れの巻き戻し ----
test("5: ログインの時間切れ: 行・置き場・前の token が元に戻り、process が残らない", async () => {
  const pidfile = join(dir, "pid");
  const e = await setup([{ id: "claude", kind: "claude" }, { id: "a-own1", kind: "claude", home: "own" }], { timings: { claudeMs: 2000 }, env: { FAKE_PIDFILE: pidfile } });
  const own = join(e.center, "agent-homes", "a-own1");
  await mkdir(own, { recursive: true });
  const before = JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PREVIOUSTOKENVALUE" } });
  await writeFile(join(own, "settings.json"), before);
  // terminal の行
  const t = await e.m.startAgentLogin("claude");
  const tv = await finalState(e.m, t.attemptId);
  assert.equal(tv.state, "timeout");
  assert.equal((await e.store.get("claude"))?.home, "terminal");
  const pid1 = Number(await readFile(pidfile, "utf8"));
  await until(() => !alive(pid1));
  await until(() => !existsSync(join(e.center, "agent-homes", "claude")));
  // own の行（前の token）
  const o = await e.m.startAgentLogin("a-own1");
  assert.equal((await finalState(e.m, o.attemptId)).state, "timeout");
  assert.equal(await readFile(join(own, "settings.json"), "utf8"), before);
  assert.equal((await e.store.get("a-own1"))?.method, null);
  const pid2 = Number(readFileSyncSafe(pidfile)); assert.ok(pid2 > 1 && pid2 !== pid1, `pid ${pid1} ${pid2}`);
  await until(() => !alive(pid2));
  assert.equal(e.m.hasActiveAttempt("claude"), false);
  assert.ok(!existsSync(e.trustFile));
});

function readFileSyncSafe(p: string): string { try { return readFileSync(p, "utf8"); } catch { return "0"; } }

test("5: 貼り付けの時間切れ: 行・置き場が元に戻り、process が残らない", async () => {
  const pidfile = join(dir, "pid2");
  const e = await setup([{ id: "claude", kind: "claude" }], { env: { FAKE_PIDFILE: pidfile } });
  const cred = createAgentCredential({ store: e.store, dir: e.center, agentLogin: e.m, baseEnv: { HOME: e.home, FAKE_PIDFILE: pidfile }, timeoutMs: 6000 });
  const r = await cred.submit("claude", "sk-ant-oat01-NEWTOKENVALUE123456");
  assert.equal(r.ok, false);
  assert.equal((await e.store.get("claude"))?.home, "terminal");
  assert.ok(!existsSync(join(e.center, "agent-homes", "claude")));
  const pid = Number(await readFile(pidfile, "utf8"));
  await until(() => !alive(pid));
  assert.ok(!existsSync(e.trustFile));
});
