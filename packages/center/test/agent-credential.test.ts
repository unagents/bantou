import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentLoginManager, type AgentLoginManager } from "../src/agent-login.js";
import { CODEX_VERIFY_MODEL, classifyCodexExec, classifyClaudeResult, createAgentCredential, type AgentCredential } from "../src/agent-credential.js";
import { createNamedAgentStore, type NamedAgentStore } from "../src/named-agents.js";
import { waitUntil } from "./helpers/wait-until.js";

// 偽の値（形だけ合う物）。本物の token・実行 file は使わない。
const TOKEN = "sk-ant-oat01-FAKEFAKEFAKEFAKEFAKEFAKE0123456789";
const API_KEY = "sk-FAKEFAKEFAKEFAKEFAKEFAKE0123456789";
const JWT = "eyJhbGciOiJGQUtFIn0.eyJzdWIiOiJmYWtlIn0.ZmFrZXNpZw";

let dir: string;
let mgr: AgentLoginManager | null = null;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "agent-cred-"));
});
afterEach(async () => { await mgr?.shutdown(); mgr = null; await rm(dir, { recursive: true, force: true }); });

// 受けた argv・env の key・stdin・cwd を FAKE_LOG（<script の dir>/log.jsonl）に記録する。動きは <script の dir>/mode の語で決まる。
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path");
const bin = __dirname; const argv = process.argv.slice(2);
const mode = fs.existsSync(path.join(bin, "mode")) ? fs.readFileSync(path.join(bin, "mode"), "utf8").trim() : "ok";
const cfg = process.env.CLAUDE_CONFIG_DIR;
fs.appendFileSync(path.join(bin, "log.jsonl"), JSON.stringify({ argv, envKeys: Object.keys(process.env), cwd: process.cwd(), cfg, hasToken: !!process.env.CLAUDE_CODE_OAUTH_TOKEN, home: process.env.HOME }) + "\\n");
if (argv[0] === "auth") {
  let ok = false;
  try { const j = JSON.parse(fs.readFileSync(path.join(cfg, "settings.json"), "utf8")); ok = !!(j.env && j.env.CLAUDE_CODE_OAUTH_TOKEN); } catch {}
  if (mode === "status-out") ok = false;
  process.stdout.write(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1);
}
const tok = process.env.CLAUDE_CODE_OAUTH_TOKEN || "";
if (mode === "hang") { setInterval(() => {}, 1000); return; }
const out = (o, c) => { process.stdout.write(JSON.stringify(o)); process.exit(c); };
if (mode === "ok") out({ type: "result", subtype: "success", is_error: false, result: "ok" }, 0);
if (mode === "invalid") out({ type: "result", is_error: true, result: "Invalid API key · Please run /login", api_error_status: 401 }, 1);
if (mode === "limit") out({ type: "result", is_error: true, result: "You've hit your limit · resets 3pm" }, 1);
if (mode === "network") { process.stderr.write("fetch failed ECONNREFUSED\\n"); process.exit(1); }
out({ type: "result", is_error: true, result: "weird failure for " + tok }, 1);
`;
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path");
const bin = __dirname; const argv = process.argv.slice(2);
const mode = fs.existsSync(path.join(bin, "mode")) ? fs.readFileSync(path.join(bin, "mode"), "utf8").trim() : "ok";
const home = process.env.CODEX_HOME; const auth = path.join(home, "auth.json");
if (argv[0] === "login" && argv[1] === "status") { process.exit(fs.existsSync(auth) ? 0 : 1); }
if (argv[0] === "exec") {
  // 確かめの問い合わせ: 動きは <bin>/exec-mode の語（無ければ ok）。auth.json の値が引数・env に無い事を test が見られるよう、受けた物を記録する
  const em = fs.existsSync(path.join(bin, "exec-mode")) ? fs.readFileSync(path.join(bin, "exec-mode"), "utf8").trim().split(",") : ["ok"];
  const n = fs.existsSync(path.join(bin, "exec-count")) ? Number(fs.readFileSync(path.join(bin, "exec-count"), "utf8")) : 0;
  fs.writeFileSync(path.join(bin, "exec-count"), String(n + 1));
  const m = em[Math.min(n, em.length - 1)];
  fs.appendFileSync(path.join(bin, "log.jsonl"), JSON.stringify({ argv, envKeys: Object.keys(process.env), env: process.env, codexHome: home, cwd: process.cwd(), cwdFiles: fs.readdirSync(process.cwd()), hasAuth: fs.existsSync(auth) }) + "\\n");
  const o = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
  if (m === "unstarted") { process.stderr.write("Error: Unknown feature flag\\n"); process.exit(1); }
  if (m === "hang") { setInterval(() => {}, 1000); return; }
  o({ type: "thread.started", thread_id: "t" }); o({ type: "turn.started" });
  const fail = (msg) => { o({ type: "error", message: msg }); o({ type: "turn.failed", error: { message: msg } }); process.exit(1); };
  if (m === "ok") { o({ type: "item.completed", item: { type: "agent_message", text: "ok" } }); o({ type: "turn.completed", usage: {} }); process.exit(0); }
  if (m === "invalid") fail("unexpected status 401 Unauthorized: Incorrect API key provided: sk-proj-****abcd. You can find your API key at https://platform.openai.com/account/api-keys., url: https://api.openai.com/v1/responses");
  if (m === "forbidden") fail("unexpected status 403 Forbidden: You have insufficient permissions for this operation. Missing scopes: api.responses.write, url: https://api.openai.com/v1/responses");
  if (m === "limit") fail("Quota exceeded. Check your plan and billing details.");
  if (m === "nomodel") fail("The model \`gpt-6-luna\` does not exist or you do not have access to it.");
  if (m === "network") fail("Connection failed: error sending request");
  fail("We’re currently experiencing high demand, which may cause temporary errors.");
}
let buf = ""; process.stdin.on("data", (d) => { buf += d; }); process.stdin.on("end", () => {
  fs.appendFileSync(path.join(bin, "log.jsonl"), JSON.stringify({ argv, envKeys: Object.keys(process.env), codexHome: home, stdinLen: buf.length, stdinHasValue: buf.trim().length > 0 }) + "\\n");
  fs.writeFileSync(path.join(bin, "last-stdin"), buf);
  // 本番の置き場の時だけ、先に前の auth.json を消してから失敗する（壊す codex の模擬）
  if (mode === "wipe" && !path.basename(path.dirname(home)).startsWith(".verify-") && !path.basename(home).startsWith(".verify-") && !home.includes(".verify-")) { try { fs.unlinkSync(auth); } catch {} process.exit(1); }
  if (mode === "reject") process.exit(1);
  if (mode === "reject-403") { process.stderr.write("Error logging in with access token: personal access token metadata request failed with status 403 Forbidden\\n"); process.exit(1); }
  if (mode === "reject-net") { process.stderr.write("Error logging in with access token: failed to request personal access token metadata: error sending request for url\\n"); process.exit(1); }
  fs.writeFileSync(auth, JSON.stringify({ fake: true }), { mode: 0o600 }); process.exit(0);
});
`;

interface Ctx { store: NamedAgentStore; cred: AgentCredential; m: AgentLoginManager; bin: string; center: string; claude: string; codex: string; terminalClaude: string; changed: string[] }
async function setup(opts: { timeoutMs?: number } = {}): Promise<Ctx> {
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  const cl = join(bin, "claude"); const cx = join(bin, "codex");
  await writeFile(cl, FAKE_CLAUDE); await chmod(cl, 0o755);
  await writeFile(cx, FAKE_CODEX); await chmod(cx, 0o755);
  const center = join(dir, "center");
  await mkdir(center, { recursive: true });
  let i = 0;
  const store = createNamedAgentStore({ dir: center, defaultHomes: { claude: join(center, "fake-home-claude"), codex: join(center, "fake-home-codex") }, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never, newId: () => `a-${++i}` });
  const a1 = await store.create({ name: "c1", kind: "claude", path: cl });
  const a2 = await store.create({ name: "x1", kind: "codex", path: cx });
  const a3 = await store.create({ name: "c-term", kind: "claude", path: cl });
  await store.setLogin(a3.id, { home: "terminal", method: null });
  const m = createAgentLoginManager({ store, dir: center, baseEnv: { PATH: process.env.PATH ?? "" }, timings: { killStepMs: 300 } });
  mgr = m;
  const changed: string[] = [];
  const cred = createAgentCredential({ store, dir: center, agentLogin: m, baseEnv: { PATH: process.env.PATH ?? "" }, timeoutMs: opts.timeoutMs, agentAuth: { notify: (id: string) => { changed.push(id); }, clearAuthFailed: () => undefined, invalidate: () => undefined } as never });
  return { store, cred, m, bin, center, claude: a1.id, codex: a2.id, terminalClaude: a3.id, changed };
}
const setMode = (c: Ctx, mode: string) => writeFile(join(c.bin, "mode"), mode);
const logOf = async (c: Ctx): Promise<Array<Record<string, unknown>>> => existsSync(join(c.bin, "log.jsonl")) ? (await readFile(join(c.bin, "log.jsonl"), "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const p = join(root, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
  }
  return out;
}
/** settings.json（claude の置き場）の外に値が 1 つも残っていない事。 */
async function assertNoValueOutside(c: Ctx, values: string[], allowed: string[] = []): Promise<void> {
  for (const f of await walk(dir)) {
    if (allowed.includes(f)) continue;
    const text = await readFile(f, "utf8").catch(() => "");
    for (const v of values) assert.ok(!text.includes(v), `値が残っている: ${f.replace(dir, "")}`);
  }
}
const scratchLeft = async (c: Ctx): Promise<string[]> => (await readdir(join(c.center, "agent-homes")).catch(() => [] as string[])).filter((n) => n.startsWith(".verify-"));

test("claude: 成功 → settings.json（0600・他の key は不変）の env にだけ値。argv・他の file・返事に値が出ない。使い捨ての置き場は消える", async () => {
  const c = await setup();
  const home = (await c.store.ensureHome(c.claude))!;
  await writeFile(join(home, "settings.json"), JSON.stringify({ permissions: { allow: ["Read"] }, env: { FOO: "bar" } }));
  const r = await c.cred.submit(c.claude, `  ${TOKEN}\n`);
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(r).includes(TOKEN), false);
  const s = JSON.parse(await readFile(join(home, "settings.json"), "utf8"));
  assert.equal(s.env.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  assert.equal(s.env.FOO, "bar");
  assert.deepEqual(s.permissions, { allow: ["Read"] });
  assert.equal((await stat(join(home, "settings.json"))).mode & 0o777, 0o600);
  assert.equal((await c.store.get(c.claude))?.method, "token");
  assert.equal((await c.store.get(c.claude))?.home ?? "own", "own");
  const log = await logOf(c);
  const ask = log.find((l) => (l.argv as string[])[0] === "-p")!;
  assert.deepEqual(ask.argv, ["-p", "ok", "--model", "haiku", "--output-format", "json", "--no-session-persistence", "--tools", ""]);
  assert.ok((ask.envKeys as string[]).includes("CLAUDE_CODE_MAX_RETRIES"), "つながらない時に、時間切れでなく claude の文が出るよう、やり直しを絞る");
  assert.equal(ask.hasToken, true); // 値は env にだけ
  assert.ok((ask.cfg as string).includes(".verify-"));
  assert.ok((ask.cwd as string).includes(".verify-"));
  assert.ok((ask.home as string).includes(".verify-"));
  const st = log.find((l) => (l.argv as string[])[0] === "auth")!;
  assert.equal(st.hasToken, false); // auth status は settings.json から読む（center は env に足さない）
  assert.deepEqual(await scratchLeft(c), []);
  await assertNoValueOutside(c, [TOKEN], [join(home, "settings.json")]);
  assert.ok(c.changed.includes(c.claude));
  // 貼り付けの成功: 進行中の知らせ 1 回 + 終わりの知らせ 1 回（それ以上は流れない）
  assert.deepEqual(c.changed, [c.claude, c.claude]);
});

test("claude: 無効な token は保存せず、前の token・settings.json・行のまま", async () => {
  const c = await setup();
  const home = (await c.store.ensureHome(c.claude))!;
  const before = JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: "old-token-value-xxxxxxxxxxxxxxxx" } });
  await writeFile(join(home, "settings.json"), before);
  await setMode(c, "invalid");
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /無効/);
  assert.equal(await readFile(join(home, "settings.json"), "utf8"), before);
  assert.equal((await c.store.get(c.claude))?.method ?? null, null);
  assert.deepEqual(await scratchLeft(c), []);
  assert.equal(JSON.stringify(r).includes(TOKEN), false);
  await assertNoValueOutside(c, [TOKEN]);
});

test("claude: 使用量の上限に当たっているだけの正しい token は、無効と言わず保存する", async () => {
  const c = await setup();
  await setMode(c, "limit");
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, true);
  assert.match(r.reason ?? "", /上限/);
  assert.equal((await c.store.get(c.claude))?.method, "token");
});

test("claude: 見分けられない失敗・つながらない・時間切れは保存せず、理由に値が出ない", async () => {
  const c = await setup({ timeoutMs: 2000 });
  await setMode(c, "weird");
  const r1 = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r1.ok, false);
  assert.match(r1.reason ?? "", /確かめられなかった/);
  assert.equal(JSON.stringify(r1).includes(TOKEN), false);
  await setMode(c, "network");
  const r2 = await c.cred.submit(c.claude, TOKEN);
  assert.match(r2.reason ?? "", /つながらない/);
  await setMode(c, "hang");
  const r3 = await c.cred.submit(c.claude, TOKEN);
  assert.match(r3.reason ?? "", /時間切れ/);
  assert.equal((await c.store.get(c.claude))?.method ?? null, null);
  assert.deepEqual(await scratchLeft(c), []);
  assert.equal(existsSync(join(c.center, "agent-homes", c.claude, "settings.json")), false);
});

test("claude: 実行 file が無い → 理由は「見つからない」", async () => {
  const c = await setup();
  await rm(join(c.bin, "claude"));
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /見つからない/);
});

test("claude: auth status が通らなければ書いた token を戻す（前の settings.json のまま）", async () => {
  const c = await setup();
  const home = (await c.store.ensureHome(c.claude))!;
  const before = JSON.stringify({ theme: "dark" });
  await writeFile(join(home, "settings.json"), before);
  await setMode(c, "status-out");
  // 問い合わせは ok だが auth status が out（mode は共通なので、問い合わせも status-out では weird になる）→ 切り分け用に ok にして status だけ out にする
  await writeFile(join(c.bin, "mode"), "ok");
  const claudePath = join(c.bin, "claude");
  const src = await readFile(claudePath, "utf8");
  await writeFile(claudePath, src.replace('if (mode === "status-out") ok = false;', "ok = false;"));
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, false);
  assert.equal(await readFile(join(home, "settings.json"), "utf8"), before);
  assert.equal((await c.store.get(c.claude))?.method ?? null, null);
});

test("claude: terminal の行は成功で own・失敗なら置き場を残さない", async () => {
  const c = await setup();
  await setMode(c, "invalid");
  await c.cred.submit(c.terminalClaude, TOKEN);
  assert.equal(existsSync(join(c.center, "agent-homes", c.terminalClaude)), false);
  assert.equal((await c.store.get(c.terminalClaude))?.home, "terminal");
  await setMode(c, "ok");
  const r = await c.cred.submit(c.terminalClaude, TOKEN);
  assert.equal(r.ok, true);
  const row = await c.store.get(c.terminalClaude);
  assert.equal(row?.home, "own");
  assert.equal(row?.method, "token");
  assert.equal(existsSync(join(c.center, "agent-homes", c.terminalClaude, ".bantou-own-login")), true);
  assert.equal(existsSync(join(c.center, "agent-homes", c.terminalClaude, ".bantou-switching")), false);
});

test("形の検査・長さ・空白: 値を文に入れずに断る。前後の空白と改行は除く", async () => {
  const c = await setup();
  for (const bad of ["", "   ", "hello", "sk-ant-oat01-short", `${TOKEN}\nextra`, `sk-ant-oat01-${"a".repeat(600)}`]) {
    const r = await c.cred.submit(c.claude, bad);
    assert.equal(r.ok, false);
    if (bad.length > 8) assert.equal((r.reason ?? "").includes(bad.trim().slice(0, 12)) && bad.trim().length > 0 && bad.trim().startsWith("sk-"), false);
  }
  assert.deepEqual(await logOf(c), []); // 形が違う物は問い合わせも起こさない
  const long = await c.cred.submit(c.codex, "sk-" + "a".repeat(17000));
  assert.equal(long.ok, false);
  assert.equal((await c.cred.submit(c.codex, "not-a-credential")).ok, false);
  assert.equal((await c.cred.submit("nope", TOKEN)).ok, false);
});

test("同じ行の貼り付け中・ブラウザの試みの間は断る。貼り付けの間は IN_PROGRESS（hasActiveAttempt）。終わったら戻る", async () => {
  const c = await setup({ timeoutMs: 5000 });
  await setMode(c, "hang");
  const p = c.cred.submit(c.claude, TOKEN);
  await waitUntil("login の試みが動き出す（hasActiveAttempt）", () => c.m.hasActiveAttempt(c.claude), { state: () => ({ cached: c.m.cachedAgentLogin(c.claude) }) });
  assert.equal(c.m.hasActiveAttempt(c.claude), true);
  assert.equal(c.m.cachedAgentLogin(c.claude), "IN_PROGRESS");
  const r2 = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r2.ok, false);
  assert.match(r2.reason ?? "", /確かめている/);
  await assert.rejects(c.m.startAgentLogin(c.claude), /貼り付け/);
  // 別の行は同時に 2 までは動く
  await setMode(c, "ok");
  const r3 = await c.cred.submit(c.codex, "bad");
  assert.equal(r3.ok, false);
  await setMode(c, "ok");
  await p; // 30 秒でなく 5 秒の時間切れで終わる
  assert.equal(c.m.hasActiveAttempt(c.claude), false);
});

test("center 全体の開始の上限に乗る（1 分に 6 回）", async () => {
  const c = await setup();
  let refused = 0;
  for (let i = 0; i < 8; i++) { const r = await c.cred.submit(c.claude, "bad-shape"); if (r.ok === false && /多すぎる/.test(r.reason ?? "")) refused++; }
  // 形の検査で落ちる物は枠に入る前に断るので、枠の数は進まない
  assert.equal(refused, 0);
  await setMode(c, "ok");
  for (let i = 0; i < 6; i++) await c.cred.submit(c.claude, TOKEN);
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /多すぎる/);
});

test("codex: API key と access token を見分けて stdin に書く（argv・env に値が出ない）", async () => {
  const c = await setup();
  const r1 = await c.cred.submit(c.codex, API_KEY);
  assert.equal(r1.ok, true);
  assert.equal(JSON.stringify(r1).includes(API_KEY), false);
  const r2 = await c.cred.submit(c.codex, `${JWT}\n`);
  assert.equal(r2.ok, true);
  const log = (await logOf(c)).filter((l) => (l.argv as string[])[0] === "login");
  assert.ok(log.some((l) => (l.argv as string[]).join(" ") === "login --with-api-key"));
  assert.ok(log.some((l) => (l.argv as string[]).join(" ") === "login --with-access-token"));
  for (const l of log) { assert.equal(l.stdinHasValue, true); assert.equal(JSON.stringify(l).includes(API_KEY), false); assert.equal(JSON.stringify(l).includes(JWT), false); }
  assert.equal((await c.store.get(c.codex))?.method, "token");
  assert.deepEqual(await scratchLeft(c), []);
  await assertNoValueOutside(c, [API_KEY, JWT], [join(c.bin, "last-stdin")]); // last-stdin は偽の codex が受けた stdin の記録（test の計器）
});

test("codex: 失敗しても前の auth.json は壊れない（codex が先に消す模擬）。使い捨ての置き場で先に通す", async () => {
  const c = await setup();
  const home = (await c.store.ensureHome(c.codex))!;
  await writeFile(join(home, "auth.json"), '{"previous":true}', { mode: 0o600 });
  await setMode(c, "reject");
  const r1 = await c.cred.submit(c.codex, API_KEY);
  assert.equal(r1.ok, false);
  assert.equal(await readFile(join(home, "auth.json"), "utf8"), '{"previous":true}');
  // 使い捨てでは通るが本番の置き場で壊す codex: 書き戻される
  await setMode(c, "wipe");
  const r2 = await c.cred.submit(c.codex, API_KEY);
  assert.equal(r2.ok, false);
  assert.equal(await readFile(join(home, "auth.json"), "utf8"), '{"previous":true}');
  assert.equal((await c.store.get(c.codex))?.method ?? null, null);
});

test("codex の API key: 保存の前に codex exec で 1 回だけ確かめる。費用を小さくする引数・空の作業 dir・値は引数と env に出ない。無効なら保存しない", async () => {
  const c = await setup();
  const ex = () => logOf(c).then((l) => l.filter((x) => (x.argv as string[])[0] === "exec"));
  await writeFile(join(c.bin, "exec-mode"), "invalid");
  const r = await c.cred.submit(c.codex, API_KEY);
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /無効/);
  assert.equal(JSON.stringify(r).includes(API_KEY), false);
  assert.equal((await c.store.get(c.codex))?.method ?? null, null, "行は替わらない");
  assert.equal(existsSync(join(c.center, "agent-homes", c.codex, "auth.json")), false, "本番の置き場に保存しない");
  const [e] = await ex();
  assert.ok(e, "exec が 1 回流れた");
  const argv = e.argv as string[];
  for (const want of [["-s", "read-only"], ["-m", CODEX_VERIFY_MODEL], ["-c", 'web_search="disabled"'], ["-c", "features.unbounded_connection_retries=false"], ["-c", 'model_provider="bantou-verify"']]) {
    assert.ok(argv.some((a, i) => a === want[0] && argv[i + 1] === want[1]), `引数に ${want.join(" ")}`);
  }
  assert.ok(argv.some((a) => /^model_providers\.bantou-verify=\{.*request_max_retries=0,stream_max_retries=0\}$/.test(a)), "やり直し 0");
  assert.ok(argv.some((a) => /^model_instructions_file=".*verify-instructions\.md"$/.test(a)), "短い指示の file");
  assert.equal(argv.at(-1), "ok");
  assert.equal(e.hasAuth, true, "値は使い捨ての置き場の auth.json からだけ読む");
  assert.ok((e.codexHome as string).includes(".verify-"));
  assert.ok((e.cwd as string).includes(".verify-"));
  assert.deepEqual(e.cwdFiles, [], "作業 dir は空");
  assert.equal(JSON.stringify(e.argv).includes(API_KEY) || JSON.stringify(e.env).includes(API_KEY), false, "引数・env に値が無い");
  assert.deepEqual(await scratchLeft(c), []);
  await assertNoValueOutside(c, [API_KEY], [join(c.bin, "last-stdin")]);
});

test("codex の API key の確かめの結果: 上限・認証は通った（model が使えない）は保存、権限が足りない・つながらない・見分けられない・時間切れは保存しない", async () => {
  const c = await setup({ timeoutMs: 6000 });
  const one = async (mode: string) => { await rm(join(c.bin, "exec-count"), { force: true }); await writeFile(join(c.bin, "exec-mode"), mode); return c.cred.submit(c.codex, API_KEY); };
  const limit = await one("limit");
  assert.equal(limit.ok, true);
  assert.match(limit.reason ?? "", /上限/);
  assert.equal((await c.store.get(c.codex))?.method, "token");
  const nomodel = await one("nomodel");
  assert.equal(nomodel.ok, true);
  assert.match(nomodel.reason ?? "", /認証は通った/);
  for (const [mode, re] of [["forbidden", /権限が足りない/], ["network", /つながらない/], ["odd", /確かめられなかった/], ["hang", /時間切れ/]] as const) {
    const home = join(c.center, "agent-homes", c.codex);
    const before = await readFile(join(home, "auth.json"), "utf8");
    const r = await one(mode);
    assert.equal(r.ok, false, mode);
    assert.match(r.reason ?? "", re, mode);
    assert.equal(JSON.stringify(r).includes(API_KEY), false);
    assert.equal(await readFile(join(home, "auth.json"), "utf8"), before, `${mode}: 前の保存はそのまま`);
  }
  assert.deepEqual(await scratchLeft(c), []);
});

test("codex の API key の確かめ: 費用を小さくする設定を受けない版（turn まで行かない）は、設定を足さずにもう 1 回流し、通れば保存", async () => {
  const c = await setup();
  await writeFile(join(c.bin, "exec-mode"), "unstarted,ok");
  const again = await c.cred.submit(c.codex, API_KEY);
  assert.equal(again.ok, true, JSON.stringify(again));
  const ex = (await logOf(c)).filter((x) => (x.argv as string[])[0] === "exec").slice(-2).map((x) => x.argv as string[]);
  assert.ok(ex[0]!.includes("-m") && !ex[1]!.includes("-m"));
  assert.ok(ex[1]!.includes("features.unbounded_connection_retries=false"));
  assert.deepEqual(await scratchLeft(c), []);
});

test("codex の access token: at- で始まる値も通す（--with-access-token・stdin）。codex が断れば「無効」、つながらない時はそう言う。確かめの exec は流さない", async () => {
  const c = await setup();
  const PAT = "at-FAKEFAKEFAKEFAKEFAKE_0123456789-abc";
  const ok = await c.cred.submit(c.codex, PAT);
  assert.equal(ok.ok, true);
  const log = (await logOf(c));
  assert.ok(log.some((l) => (l.argv as string[]).join(" ") === "login --with-access-token" && l.stdinHasValue === true));
  assert.equal(log.some((l) => (l.argv as string[])[0] === "exec"), false, "access token は login が確かめる");
  await setMode(c, "reject-403");
  const bad = await c.cred.submit(c.codex, PAT);
  assert.equal(bad.ok, false);
  assert.match(bad.reason ?? "", /無効/);
  await setMode(c, "reject-net");
  const net = await c.cred.submit(c.codex, PAT);
  assert.equal(net.ok, false);
  assert.match(net.reason ?? "", /つながらない/);
  for (const r of [ok, bad, net]) assert.equal(JSON.stringify(r).includes(PAT), false);
  assert.equal((await c.cred.submit(c.codex, "at-short")).ok, false, "短すぎる at- は形で断る");
  await assertNoValueOutside(c, [PAT], [join(c.bin, "last-stdin")]);
});

test("codex の確かめの分類: 0.174.0 の実物の出力の形", () => {
  const out = (...msgs: string[]) => [{ type: "thread.started" }, { type: "turn.started" }, ...msgs.flatMap((m) => [{ type: "error", message: m }]), { type: "turn.failed", error: { message: msgs.at(-1) } }].map((x) => JSON.stringify(x)).join("\n");
  assert.equal(classifyCodexExec(0, [{ type: "thread.started" }, { type: "turn.started" }, { type: "turn.completed" }].map((x) => JSON.stringify(x)).join("\n")).cls, "ok");
  assert.equal(classifyCodexExec(1, out("unexpected status 401 Unauthorized: Incorrect API key provided: sk-proj-****cDc0. You can find your API key at https://platform.openai.com/account/api-keys., url: https://api.openai.com/v1/responses")).cls, "invalid");
  assert.equal(classifyCodexExec(1, out("unexpected status 403 Forbidden: You have insufficient permissions for this operation.")).cls, "forbidden");
  assert.equal(classifyCodexExec(1, out("Quota exceeded. Check your plan and billing details.")).cls, "limit");
  assert.equal(classifyCodexExec(1, out("The model `gpt-6-luna` does not exist or you do not have access to it.")).cls, "authed");
  assert.equal(classifyCodexExec(1, out('{"error":{"message":"Your organization must be verified to stream this model.","type":"invalid_request_error","code":"unsupported_value"}}')).cls, "authed");
  assert.equal(classifyCodexExec(1, out("Connection failed: error sending request")).cls, "network");
  assert.equal(classifyCodexExec(1, out("We’re currently experiencing high demand, which may cause temporary errors.")).cls, "unknown");
  assert.equal(classifyCodexExec(1, "Error: Unknown feature flag: x").cls, "unstarted");
});

test("claude の分類: 状態・文から、無効 / 上限 / つながらない / 見分けられないを分ける", () => {
  assert.equal(classifyClaudeResult(0, JSON.stringify({ is_error: false, result: "ok" }), "").cls, "ok");
  assert.equal(classifyClaudeResult(1, JSON.stringify({ is_error: true, result: "x", api_error_status: 401 }), "").cls, "invalid");
  assert.equal(classifyClaudeResult(1, JSON.stringify({ is_error: true, result: "x", api_error_status: 429 }), "").cls, "limit");
  assert.equal(classifyClaudeResult(1, JSON.stringify({ is_error: true, result: "5-hour limit reached ∙ resets 3pm" }), "").cls, "limit");
  assert.equal(classifyClaudeResult(1, "", "OAuth token has expired").cls, "invalid");
  assert.equal(classifyClaudeResult(1, "", "fetch failed").cls, "network");
  // claude 2.1.347 の実物の文（2026-12-18 に、形だけ合う偽の token と、つながらない env で実測）
  const real = (status: number | null, result: string) => classifyClaudeResult(1, JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: status, terminal_reason: "api_error", result }), "").cls;
  assert.equal(real(401, "Failed to authenticate. API Error: 401 OAuth access token is invalid."), "invalid");
  assert.equal(real(null, "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"), "network");
  assert.equal(real(null, "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"), "network");
  assert.equal(classifyClaudeResult(1, "", "something odd").cls, "unknown");
  assert.equal(classifyClaudeResult(0, "not json", "").cls, "unknown");
});

test("保存した後の session の起動の env に CLAUDE_CODE_OAUTH_TOKEN を center が足さない", async () => {
  const c = await setup();
  const r = await c.cred.submit(c.claude, TOKEN);
  assert.equal(r.ok, true);
  const l = c.store.launchFor(c.claude);
  assert.ok(l && !("error" in l));
  assert.equal(Object.keys((l as { env: Record<string, string> }).env).some((k) => k === "CLAUDE_CODE_OAUTH_TOKEN"), false);
  assert.equal(JSON.stringify(l).includes(TOKEN), false);
});

test("center が落ちて残った使い捨ての置き場は、次の起動（生成）で消える", async () => {
  const c = await setup();
  const stale = join(c.center, "agent-homes", ".verify-deadbeef");
  await mkdir(join(stale, "config"), { recursive: true });
  await writeFile(join(stale, "config", "x"), "1");
  createAgentCredential({ store: c.store, dir: c.center, agentLogin: c.m });
  assert.equal(existsSync(stale), false);
});
