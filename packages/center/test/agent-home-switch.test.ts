// C3: 引き継いだ行（terminal）のログインの置き場への切り替え・settings.json の写し・codex の写し・token 除去・外す時。
// 偽の実行 file だけを使う（本物の claude・codex は使わない）。端末側の置き場は fake の dir。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile, lstat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentLoginManager, type AgentLoginManager } from "../src/agent-login.js";
import { copyClaudeSettings, sanitizeClaudeSettings, sanitizeCodexConfig, copyCodexHome } from "../src/agent-home-switch.js";
import { createNamedAgentStore, type NamedAgentStore } from "../src/named-agents.js";

let dir: string;
let mgr: AgentLoginManager | null = null;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "home-switch-"));
});
afterEach(async () => { await mgr?.shutdown(); mgr = null; await chmodTree(dir); await rm(dir, { recursive: true, force: true }); });
async function chmodTree(p: string): Promise<void> {
  try { const st = await lstat(p); if (st.isDirectory()) { await chmod(p, 0o700); for (const e of await readdir(p)) await chmodTree(join(p, e)); } } catch { /* 無い */ }
}

const TOKEN = "sk-ant-oat01-SECRETSECRETSECRETSECRET";
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("fs"); const path = require("path");
const home = process.env.CLAUDE_CONFIG_DIR; const mark = path.join(home, "logged-in");
const a = process.argv.slice(2).join(" ");
function hasTok() { try { const j = JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")); return !!(j.env && j.env.CLAUDE_CODE_OAUTH_TOKEN); } catch { return false; } }
if (a === "auth status --json") { const ok = fs.existsSync(mark) || hasTok(); process.stdout.write(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
if (a === "auth login --claudeai") {
  process.stdout.write("visit:\\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\\nPaste code here if prompted > ");
  let buf = ""; process.stdin.on("data", (d) => { buf += d; if (buf.includes("\\n")) { const c = buf.trim(); if (c === "ok") { if (!process.env.FAKE_NOMARK) fs.writeFileSync(mark, "1"); process.exit(0); } else { process.stdout.write("Invalid code\\n"); process.exit(1); } } });
  setInterval(() => {}, 1000); return;
}
process.exit(2);
`;
const FAKE_CODEX = `#!${process.execPath}
const fs = require("fs"); const path = require("path");
const home = process.env.CODEX_HOME; const mark = path.join(home, "logged-in");
const a = process.argv.slice(2).join(" ");
if (a === "login status") { const ok = fs.existsSync(mark); process.exit(ok ? 0 : 1); }
if (a === "login --device-auth") {
  process.stdout.write("Open https://auth.openai.com/codex/device\\nEnter code: ABCD-12345\\n");
  setTimeout(() => { fs.writeFileSync(mark, "1"); process.exit(0); }, 150);
  return;
}
process.exit(2);
`;

async function hashTree(p: string): Promise<string> {
  const h = createHash("sha256");
  async function walk(q: string): Promise<void> {
    const st = await lstat(q);
    if (st.isDirectory()) { for (const e of (await readdir(q)).sort()) { h.update(`d:${e}\n`); await walk(join(q, e)); } }
    else if (st.isSymbolicLink()) h.update("l\n");
    else { h.update(await readFile(q)); h.update(`m${st.mode}`); }
  }
  await walk(p);
  return h.digest("hex");
}

interface Env {
  store: NamedAgentStore; m: AgentLoginManager; center: string; termClaude: string; termCodex: string;
  switched: string[]; removedLogout: string[]; running: { v: string[] };
}
async function setup(rows: Record<string, unknown>[] = [], env: NodeJS.ProcessEnv = {}): Promise<Env> {
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  await writeFile(join(bin, "claude"), FAKE_CLAUDE); await chmod(join(bin, "claude"), 0o755);
  await writeFile(join(bin, "codex"), FAKE_CODEX); await chmod(join(bin, "codex"), 0o755);
  const center = join(dir, "center");
  const termClaude = join(dir, "term-claude");
  const termCodex = join(dir, "term-codex");
  await mkdir(center, { recursive: true }); await mkdir(termClaude, { recursive: true }); await mkdir(termCodex, { recursive: true });
  const mk = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, name: id, kind, path: join(bin, kind), createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null, ...extra });
  const base = rows.length ? rows.map((r) => mk(String(r.id), String(r.kind), r)) : [mk("claude", "claude"), mk("codex", "codex")];
  await writeFile(join(center, "agents.json"), JSON.stringify({ version: 2, agents: base }));
  const removedLogout: string[] = [];
  const store = createNamedAgentStore({
    dir: center, defaultHomes: { claude: termClaude, codex: termCodex },
    check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never,
    beforeRemoveHome: async (a) => { removedLogout.push(a.id); },
  });
  const switched: string[] = []; const running = { v: [] as string[] };
  const m = createAgentLoginManager({ store, dir: center, baseEnv: env, timings: { killStepMs: 300, startIntervalMs: 0 }, runningSessions: () => running.v, onSwitched: (id) => { switched.push(id); } });
  mgr = m;
  return { store, m, center, termClaude, termCodex, switched, removedLogout, running };
}
// 上限は 20 秒（並べて流して重い時、5 秒では login の結末が間に合わない回があった）
async function until<T>(fn: () => T | null | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("until: 時間切れ"); await new Promise((r) => setTimeout(r, 20)); }
}
const finalState = (m: AgentLoginManager, id: string) => until(() => { const v = m.agentLoginAttempt(id); return v && ["succeeded", "failed", "cancelled", "timeout"].includes(v.state) ? v : null; });
async function claudeLogin(e: Env, id: string, code: string) {
  const v0 = await e.m.startAgentLogin(id);
  await until(() => e.m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  await e.m.submitAgentLoginCode(v0.attemptId, code);
  return finalState(e.m, v0.attemptId);
}

const TERM_SETTINGS = {
  apiKeyHelper: "/bin/h", forceLoginMethod: "console", forceLoginOrgUUID: "x", awsAuthRefresh: "a", awsCredentialExport: "b", gcpAuthRefresh: "c",
  hooks: { PreToolUse: [{ matcher: "Bash" }] }, permissions: { allow: ["Bash(ls)"] },
  env: { ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: TOKEN, CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "p", GOOGLE_X: "g", VERTEX_Y: "v", KEEP_ME: "1", FOO: "bar" },
};

test("claude の terminal の行: ログイン成功で own に替わり、settings.json は認証に関わる key を除いて写る。端末側は不変", async () => {
  const e = await setup();
  await writeFile(join(e.termClaude, "settings.json"), JSON.stringify(TERM_SETTINGS));
  await mkdir(join(e.termClaude, "projects"), { recursive: true });
  await writeFile(join(e.termClaude, "projects", "x.jsonl"), "conv");
  const before = await hashTree(e.termClaude);
  const v = await claudeLogin(e, "claude", "ok");
  assert.equal(v.state, "succeeded");
  const row = await e.store.get("claude");
  assert.equal(row?.home, "own");
  assert.equal(row?.method, "browser");
  const home = join(e.center, "agent-homes", "claude");
  const s = JSON.parse(await readFile(join(home, "settings.json"), "utf8"));
  assert.deepEqual(s, { hooks: TERM_SETTINGS.hooks, permissions: TERM_SETTINGS.permissions, env: { KEEP_ME: "1", FOO: "bar" } });
  assert.equal((await stat(join(home, "settings.json"))).mode & 0o777, 0o600);
  assert.ok(existsSync(join(home, ".bantou-own-login")));
  assert.ok(!existsSync(join(home, ".bantou-switching")));
  assert.deepEqual(e.switched, ["claude"]);
  assert.equal(await hashTree(e.termClaude), before);
});

test("claude の terminal の行: 失敗・取り消しで行は terminal のまま、置き場は残らない。前から在った置き場は消さない", async () => {
  const e = await setup();
  const home = join(e.center, "agent-homes", "claude");
  const bad = await claudeLogin(e, "claude", "bad");
  assert.equal(bad.state, "failed");
  await until(() => !existsSync(home));
  assert.equal((await e.store.get("claude"))?.home, "terminal");
  assert.deepEqual(e.switched, []);
  // 取り消し
  const v0 = await e.m.startAgentLogin("claude");
  await until(() => e.m.agentLoginAttempt(v0.attemptId)?.state === "waiting-code");
  assert.ok(existsSync(home));
  await e.m.cancelAgentLogin(v0.attemptId);
  await until(() => !existsSync(home));
  assert.equal((await e.store.get("claude"))?.home, "terminal");
  // 前から印 file の在る置き場
  await mkdir(home, { recursive: true });
  await writeFile(join(home, ".bantou-own-login"), "");
  await writeFile(join(home, "keep"), "x");
  const bad2 = await claudeLogin(e, "claude", "bad");
  assert.equal(bad2.state, "failed");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(existsSync(join(home, "keep")));
  assert.equal((await e.store.get("claude"))?.home, "terminal");
});

test("center が落ちて残った試みの置き場（.bantou-switching）は次の起動で片付く。印の無い置き場は消さない", async () => {
  const e = await setup();
  const h1 = join(e.center, "agent-homes", "claude");
  const h2 = join(e.center, "agent-homes", "codex");
  await mkdir(h1, { recursive: true }); await writeFile(join(h1, ".bantou-switching"), ""); await writeFile(join(h1, "x"), "1");
  await mkdir(h2, { recursive: true }); await writeFile(join(h2, "keep"), "1");
  await mgr?.shutdown();
  mgr = createAgentLoginManager({ store: e.store, dir: e.center, baseEnv: {} });
  await until(() => !existsSync(h1));
  assert.ok(existsSync(join(h2, "keep")));
});

test("settings.json の写し: 無い・壊れている・symlink でも落ちない。在る settings.json は上書きしない", async () => {
  const src = join(dir, "s"); const dst = join(dir, "d");
  await mkdir(src); await mkdir(dst);
  assert.equal(await copyClaudeSettings(src, dst), false); // 無い
  await writeFile(join(src, "settings.json"), "{broken");
  assert.equal(await copyClaudeSettings(src, dst), false); // 壊れている
  await writeFile(join(src, "settings.json"), "[1]");
  assert.equal(await copyClaudeSettings(src, dst), false); // object でない
  const real = join(dir, "real.json");
  await writeFile(real, JSON.stringify({ a: 1, env: { ANTHROPIC_X: "1", Y: "2" } }));
  await rm(join(src, "settings.json")); await symlink(real, join(src, "settings.json"));
  assert.equal(await copyClaudeSettings(src, dst), true); // symlink の src
  assert.deepEqual(JSON.parse(await readFile(join(dst, "settings.json"), "utf8")), { a: 1, env: { Y: "2" } });
  // 在る物（利用者の手作りの token つき）は上書きしない
  await writeFile(join(dst, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } }));
  assert.equal(await copyClaudeSettings(src, dst), false);
  assert.match(await readFile(join(dst, "settings.json"), "utf8"), /CLAUDE_CODE_OAUTH_TOKEN/);
  // dst が壊れた symlink でも触らない
  const dst2 = join(dir, "d2"); await mkdir(dst2); await symlink(join(dir, "nowhere"), join(dst2, "settings.json"));
  assert.equal(await copyClaudeSettings(src, dst2), false);
  assert.equal(sanitizeClaudeSettings(null), null);
});

test("新しく足す claude の行も settings.json の写しを持つ", async () => {
  const e = await setup();
  await writeFile(join(e.termClaude, "settings.json"), JSON.stringify(TERM_SETTINGS));
  const r = await e.store.create({ name: "new1", kind: "claude" });
  await e.store.ensureHome(r.id);
  const s = JSON.parse(await readFile(join(e.center, "agent-homes", r.id, "settings.json"), "utf8"));
  assert.equal(s.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(s.env.FOO, "bar");
  assert.equal(s.apiKeyHelper, undefined);
});

test("ブラウザのログイン成功で、置き場の settings.json の貼り付けの token を外し、method が browser になる", async () => {
  const e = await setup([{ id: "a-1", kind: "claude", home: "own", method: "token" }]);
  const home = join(e.center, "agent-homes", "a-1");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "settings.json"), JSON.stringify({ hooks: { x: 1 }, env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, FOO: "1" } }));
  const v = await claudeLogin(e, "a-1", "ok");
  assert.equal(v.state, "succeeded");
  const txt = await readFile(join(home, "settings.json"), "utf8");
  assert.doesNotMatch(txt, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.deepEqual(JSON.parse(txt), { hooks: { x: 1 }, env: { FOO: "1" } });
  assert.equal((await e.store.get("a-1"))?.method, "browser");
  assert.equal((await e.store.get("a-1"))?.home, "own");
  assert.deepEqual(e.switched, ["a-1"]);
});

test("token を外した後の auth status が通らなければ書き戻して失敗にする。値は理由に出ない", async () => {
  const e = await setup([{ id: "a-1", kind: "claude", home: "own", method: "token" }], { FAKE_NOMARK: "1" });
  const home = join(e.center, "agent-homes", "a-1");
  await mkdir(home, { recursive: true });
  const original = JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
  await writeFile(join(home, "settings.json"), original);
  const v = await claudeLogin(e, "a-1", "ok");
  assert.equal(v.state, "failed");
  assert.doesNotMatch(v.reason ?? "", /SECRET/);
  assert.equal(await readFile(join(home, "settings.json"), "utf8"), original);
  assert.equal((await e.store.get("a-1"))?.method, "token");
  assert.deepEqual(e.switched, []);
});

test("codex の terminal の行: 会話と設定を写し、auth.json は写さず、config.toml の認証の物を除き、成功で own に替わる。端末側は不変", async () => {
  const e = await setup();
  const t = e.termCodex;
  await mkdir(join(t, "sessions", "2026"), { recursive: true });
  await writeFile(join(t, "sessions", "2026", "r.jsonl"), "conv");
  await writeFile(join(t, "session_index.jsonl"), "idx");
  { const { DatabaseSync } = await import("node:sqlite"); const d = new DatabaseSync(join(t, "state_5.sqlite")); d.exec("CREATE TABLE t(x)"); d.close(); }
  await writeFile(join(t, "auth.json"), '{"tokens":"SECRET"}');
  await writeFile(join(t, "config.toml"), 'model = "x"\npreferred_auth_method = "apikey"\nexperimental_bearer_token = "SECRET"\n[model_providers.p]\nname = "p"\nenv_key = "K"\n[auth_stuff]\na = 1\n[tui]\ntheme = "d"\n');
  const before = await hashTree(t);
  const v0 = await e.m.startAgentLogin("codex");
  const v = await finalState(e.m, v0.attemptId);
  assert.equal(v.state, "succeeded");
  const home = join(e.center, "agent-homes", "codex");
  assert.equal(await readFile(join(home, "sessions", "2026", "r.jsonl"), "utf8"), "conv");
  assert.ok(existsSync(join(home, "state_5.sqlite")));
  assert.equal(await readFile(join(home, "session_index.jsonl"), "utf8"), "idx");
  const cfg = await readFile(join(home, "config.toml"), "utf8");
  assert.doesNotMatch(cfg, /SECRET|preferred_auth/);
  assert.match(cfg, /env_key = "K"/);
  assert.match(cfg, /\[auth_stuff\]/);
  assert.match(cfg, /model = "x"/);
  assert.match(cfg, /theme = "d"/);
  const names = await readdir(home);
  assert.ok(!names.includes("auth.json"));
  assert.ok(!names.some((n) => n.startsWith(".bantou-copy")));
  assert.equal((await e.store.get("codex"))?.home, "own");
  assert.equal(await hashTree(t), before);
});

test("codex: 動いている session が在る時は始める前に断る。写しが失敗したら切り替えず、置き場も残さない", async () => {
  const e = await setup();
  e.running.v = ["s1"];
  await assert.rejects(e.m.startAgentLogin("codex"), /s1.*止める/);
  assert.equal((await e.store.get("codex"))?.home, "terminal");
  assert.ok(!existsSync(join(e.center, "agent-homes", "codex")));
  e.running.v = [];
  // 読めない file が在る → 写しが失敗
  await mkdir(join(e.termCodex, "sessions"), { recursive: true });
  await writeFile(join(e.termCodex, "sessions", "a.jsonl"), "x");
  await writeFile(join(e.termCodex, "sessions", "b.jsonl"), "y");
  await chmod(join(e.termCodex, "sessions", "b.jsonl"), 0o000);
  const v0 = await e.m.startAgentLogin("codex");
  const v = await finalState(e.m, v0.attemptId);
  await chmod(join(e.termCodex, "sessions", "b.jsonl"), 0o600);
  if (process.getuid?.() === 0) return; // root では読めてしまう
  assert.equal(v.state, "failed");
  assert.match(v.reason ?? "", /写し/);
  await until(() => !existsSync(join(e.center, "agent-homes", "codex")));
  assert.equal((await e.store.get("codex"))?.home, "terminal");
  assert.deepEqual(e.switched, []);
});

test("codex の写し: 在る物は上書きせず、失敗した時はこの呼びで足した物を消す", async () => {
  const src = join(dir, "cs"); const dst = join(dir, "cd");
  await mkdir(join(src, "sessions"), { recursive: true }); await mkdir(dst);
  await writeFile(join(src, "sessions", "a"), "new"); await writeFile(join(src, "session_index.jsonl"), "idx");
  await writeFile(join(dst, "session_index.jsonl"), "mine");
  const r = await copyCodexHome(src, dst);
  assert.equal(await readFile(join(dst, "session_index.jsonl"), "utf8"), "mine");
  assert.equal(await readFile(join(dst, "sessions", "a"), "utf8"), "new");
  await r.undo();
  assert.ok(!existsSync(join(dst, "sessions")));
  assert.ok(existsSync(join(dst, "session_index.jsonl")));
  assert.equal(sanitizeCodexConfig('a = 1\nforced_login_method = "api"\nnote = """\nline\n"""\nb = 2'), 'a = 1\nnote = """\nline\n"""\nb = 2');
});

test("外す時: terminal の行は logout も消去も流さない。own で token の行・settings に token の行は logout を流さず置き場だけ消す。browser の行は今のとおり", async () => {
  const e = await setup([
    { id: "claude", kind: "claude" },
    { id: "a-1", kind: "claude", home: "own", method: "token" },
    { id: "a-2", kind: "claude", home: "own", method: null },
    { id: "a-3", kind: "claude", home: "own", method: "browser" },
  ]);
  await writeFile(join(e.termClaude, "settings.json"), "{}");
  const termBefore = await hashTree(e.termClaude);
  // terminal の行（同じ id の置き場が万一在っても触らない）
  const h0 = join(e.center, "agent-homes", "claude"); await mkdir(h0, { recursive: true }); await writeFile(join(h0, "keep"), "1");
  assert.equal(await e.store.remove("claude"), true);
  assert.ok(existsSync(join(h0, "keep")));
  assert.deepEqual(e.removedLogout, []);
  // token の行: 外の先を指す symlink の先は消えない
  const outside = join(dir, "outside"); await mkdir(outside); await writeFile(join(outside, "o"), "1");
  const h1 = join(e.center, "agent-homes", "a-1"); await mkdir(h1, { recursive: true }); await symlink(outside, join(h1, "link"));
  await e.store.remove("a-1");
  assert.ok(!existsSync(h1));
  assert.ok(existsSync(join(outside, "o")));
  // settings に token が在る行
  const h2 = join(e.center, "agent-homes", "a-2"); await mkdir(h2, { recursive: true });
  await writeFile(join(h2, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } }));
  await e.store.remove("a-2");
  assert.ok(!existsSync(h2));
  assert.deepEqual(e.removedLogout, []);
  // browser の行は logout を流してから消す
  const h3 = join(e.center, "agent-homes", "a-3"); await mkdir(h3, { recursive: true });
  await e.store.remove("a-3");
  assert.deepEqual(e.removedLogout, ["a-3"]);
  assert.ok(!existsSync(h3));
  assert.equal(await hashTree(e.termClaude), termBefore);
});

test("F1-0111 3: token を外す前の settings.json は退避され、落ちた後の起動で token の key だけが戻る（その後の変更は残る）。成功で退避は消える", async () => {
  const { stripOauthToken, recoverTokenBackups, discardTokenBackup, OAUTH_TOKEN_KEY } = await import("../src/agent-home-switch.js");
  const base = join(process.cwd(), ".test-tmp", `strip-${process.pid}-${Date.now()}`);
  const home = join(base, "h1");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "settings.json"), JSON.stringify({ env: { [OAUTH_TOKEN_KEY]: "dummy-token", A: "1" }, theme: "x" }));
  assert.ok(await stripOauthToken(home));
  assert.ok(existsSync(join(home, "settings.json.bantou-token-backup")));
  assert.equal((await stat(join(home, "settings.json.bantou-token-backup"))).mode & 0o777, 0o600);
  // 落ちた後に利用者が設定を変えた
  await writeFile(join(home, "settings.json"), JSON.stringify({ env: { A: "1" }, theme: "changed" }));
  assert.equal(await recoverTokenBackups(base), 1);
  const j = JSON.parse(await readFile(join(home, "settings.json"), "utf8"));
  assert.equal(j.theme, "changed");
  assert.equal(j.env[OAUTH_TOKEN_KEY], "dummy-token");
  assert.ok(!existsSync(join(home, "settings.json.bantou-token-backup")));
  // 成功: 退避が消える
  await writeFile(join(home, "settings.json"), JSON.stringify({ env: { [OAUTH_TOKEN_KEY]: "t2" } }));
  await stripOauthToken(home);
  await discardTokenBackup(home);
  assert.ok(!existsSync(join(home, "settings.json.bantou-token-backup")));
  await rm(base, { recursive: true, force: true });
});

test("F1-0111 5: codex の sqlite は VACUUM INTO で写す（WAL の中身も入る）。壊れた db は切り替えず理由を出す", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const base = join(process.cwd(), ".test-tmp", `sq-${process.pid}-${Date.now()}`);
  const src = join(base, "src"); const dst = join(base, "dst");
  await mkdir(src, { recursive: true });
  const db = new DatabaseSync(join(src, "state_5.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (1),(2);"); // 開いたまま（書き込み中の端末）
  await copyCodexHome(src, dst);
  const copy = new DatabaseSync(join(dst, "state_5.sqlite"), { readOnly: true });
  assert.equal((copy.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n, 2);
  copy.close(); db.close();
  assert.ok(!existsSync(join(dst, "state_5.sqlite-wal")));
  const src2 = join(base, "src2"); const dst2 = join(base, "dst2");
  await mkdir(src2, { recursive: true });
  await writeFile(join(src2, "state_5.sqlite"), "not a database ".repeat(100));
  await assert.rejects(copyCodexHome(src2, dst2), /sqlite/);
  assert.ok(!existsSync(join(dst2, "state_5.sqlite")));
  await rm(base, { recursive: true, force: true });
});
