import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentAuthState, type AgentAuthDeps } from "../src/agent-auth.js";
import { createAgentLoginManager, type AgentLoginManager, type ProbeResult } from "../src/agent-login.js";
import { createNamedAgentStore } from "../src/named-agents.js";

let dir: string;
let mgr: AgentLoginManager | null = null;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "agent-auth-"));
});
afterEach(async () => { await mgr?.shutdown(); mgr = null; await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error("until: 時間切れ"); await tick(5); }
}

function make(over: Partial<AgentAuthDeps> & { results?: Record<string, ProbeResult> } = {}) {
  let t = 1_000_000;
  const calls: string[] = [];
  let active = 0;
  let maxActive = 0;
  const results = over.results ?? {};
  const deps: AgentAuthDeps = {
    now: () => t,
    bootAt: 500_000,
    listIds: async () => ["a", "b", "c", "d", "e"],
    probe: async (id) => { calls.push(id); active++; maxActive = Math.max(maxActive, active); await tick(15); active--; return results[id] ?? { state: "in", expiresAt: null }; },
    agentIdOf: (s) => (s === "main" || s === "main:temp" ? "a" : undefined),
    ...over,
  };
  const auth = createAgentAuthState(deps);
  const changes: string[] = [];
  auth.onChange((id) => changes.push(id));
  return { auth, calls, changes, advance: (ms: number) => { t += ms; }, at: () => t, maxActive: () => maxActive, results };
}

// T-L 状態
test("T-L: 結果の無い行は CHECKING、確認の後に結果と通知。60 秒以内は再確認しない・過ぎても前の結果のまま（CHECKING に戻らない）", async () => {
  const m = make();
  assert.equal(m.auth.statusOf("a").status, "CHECKING");
  m.auth.checkAll("list");
  m.auth.checkAll("list"); // 連打しても 1 回
  await until(() => m.calls.length === 5 && m.auth.statusOf("e").status === "SIGNED_IN");
  assert.deepEqual([...m.calls].sort(), ["a", "b", "c", "d", "e"]);
  assert.ok(m.changes.includes("a"));
  assert.ok(m.maxActive() <= 3, `同時 ${m.maxActive()}`);
  const n = m.changes.length;
  m.auth.checkAll("list");
  await tick(30);
  assert.equal(m.calls.length, 5); // 60 秒以内
  m.advance(61_000);
  m.auth.checkAll("list");
  m.auth.checkAll("list");
  // 裏で確かめている間も前の結果
  assert.equal(m.auth.statusOf("a").status, "SIGNED_IN");
  await until(() => m.calls.length === 10);
  await tick(30);
  assert.equal(m.calls.length, 10); // 1 行につき 60 秒に 1 回
  assert.equal(m.auth.statusOf("a").status, "SIGNED_IN");
  assert.equal(m.changes.length, n, "同じ中身は流さない");
  assert.ok(m.auth.statusOf("a").checkedAt! > 1_000_000);
});

test("T-L: 期限・ログインしていない・確認できない・codex の期限無し", async () => {
  const m = make({ results: { a: { state: "in", expiresAt: 900_000 }, b: { state: "out" }, c: { state: "unavailable", reason: "実行 file が見つからない" }, d: { state: "in", expiresAt: 2_000_000 }, e: { state: "in", expiresAt: null } } });
  m.auth.checkAll("startup");
  await until(() => m.auth.statusOf("e").status === "SIGNED_IN" && m.auth.statusOf("a").status !== "CHECKING" && m.auth.statusOf("c").status !== "CHECKING");
  assert.equal(m.auth.statusOf("a").status, "NEEDS_LOGIN");
  assert.match(m.auth.statusOf("a").reason!, /期限が切れた/);
  assert.equal(m.auth.statusOf("b").reason, "ログインしていない");
  assert.deepEqual([m.auth.statusOf("c").status, m.auth.statusOf("c").reason], ["UNAVAILABLE", "実行 file が見つからない"]);
  assert.deepEqual([m.auth.statusOf("d").status, m.auth.statusOf("d").expiresAt], ["SIGNED_IN", 2_000_000]);
  // 時間が過ぎて期限が来たら、確かめ直さなくても NEEDS_LOGIN
  m.advance(1_500_000);
  assert.equal(m.auth.statusOf("d").status, "NEEDS_LOGIN");
});

test("T-L: 確認し直す（visible）は CHECKING を見せ、連打しても 1 回だけ走る", async () => {
  const m = make();
  m.auth.checkAll("list");
  await until(() => m.auth.statusOf("a").status === "SIGNED_IN");
  const before = m.calls.filter((x) => x === "a").length;
  const p1 = m.auth.check("a", true);
  const p2 = m.auth.check("a", true);
  assert.equal(m.auth.statusOf("a").status, "CHECKING");
  await Promise.all([p1, p2]);
  assert.equal(m.calls.filter((x) => x === "a").length, before + 1);
  assert.equal(m.auth.statusOf("a").status, "SIGNED_IN");
});

test("T-L: login の試みが動いている間は IN_PROGRESS が最優先。終わりの通知（成功・失敗・時間切れ）で変わる", async () => {
  let active = true;
  let end: ((id: string, ok: boolean) => void) | undefined;
  const m = make({ loginActive: () => active, onLoginEnd: (fn) => { end = fn; } });
  m.auth.markAuthFailed("a");
  assert.equal(m.auth.statusOf("a").status, "IN_PROGRESS");
  m.changes.length = 0;
  active = false;
  end!("a", false); // 失敗・時間切れ: 元（印）に戻る
  assert.deepEqual(m.changes, ["a"]);
  assert.equal(m.auth.statusOf("a").status, "NEEDS_LOGIN");
  end!("a", false); // 同じ中身は流さない
  assert.deepEqual(m.changes, ["a"]);
  end!("a", true); // 成功: 印を消し確かめ直す
  await until(() => m.auth.statusOf("a").status === "SIGNED_IN");
});

// T-F 失敗の印
const notice = (at: number) => ({ kind: "notice", at, code: "auth_required" });
const turnOk = (at: number) => ({ kind: "turn_end", at, result: "success" });

test("T-F: notice auth_required で NEEDS_LOGIN。確認が SIGNED_IN でも保ち、再起動を越え、本文は file に入らない。確認の結果では消えない", async () => {
  const m = make({ dir });
  m.auth.checkAll("list");
  await until(() => m.auth.statusOf("a").status === "SIGNED_IN");
  m.changes.length = 0;
  m.auth.observe("main", notice(1_000_100));
  assert.deepEqual([m.auth.statusOf("a").status, m.auth.statusOf("a").reason], ["NEEDS_LOGIN", "会話で認証に失敗した"]);
  assert.deepEqual(m.changes, ["a"]);
  await m.auth.check("a", false);
  assert.equal(m.auth.statusOf("a").status, "NEEDS_LOGIN");
  const f = join(dir, "agent-auth.json");
  assert.equal((await stat(f)).mode & 0o777, 0o600);
  const raw = await readFile(f, "utf8");
  assert.deepEqual(Object.keys(JSON.parse(raw).failed), ["a"]);
  assert.equal(JSON.parse(raw).failed.a.reason, "authentication_failed");
  assert.ok(!existsSync(`${f}.${process.pid}.tmp`));
  const again = createAgentAuthState({ dir }); // 起こし直し
  assert.equal(again.statusOf("a").status, "NEEDS_LOGIN");
});

test("T-F: 会話の記録の読み直し（center の起動より前の event）では印を付けない。agentId の無い session・別の行にも付けない", async () => {
  const m = make({ dir });
  m.auth.observe("main", notice(400_000)); // bootAt より前
  assert.notEqual(m.auth.statusOf("a").reason, "会話で認証に失敗した");
  assert.ok(!existsSync(join(dir, "agent-auth.json")));
  m.auth.observe("other", notice(1_000_100));
  assert.ok(!existsSync(join(dir, "agent-auth.json")));
  m.auth.observe("main:temp", notice(1_000_100)); // 一時チャットは親の行へ
  assert.equal(m.auth.statusOf("a").reason, "会話で認証に失敗した");
});

test("T-F: 後の turn の成功で消える（失敗した turn の終わりでは消えない）。読み直した古い失敗で付け直さない", async () => {
  const m = make({ dir });
  m.auth.observe("main", notice(1_000_100));
  m.auth.observe("main", { kind: "turn_end", at: 1_000_110, result: "error" });
  m.auth.observe("main", turnOk(1_000_120)); // 起こし直しの前から続く成功でない turn の終わり…ではなく次の成功 turn
  assert.notEqual(m.auth.statusOf("a").reason, "会話で認証に失敗した");
  assert.ok(!JSON.parse(await readFile(join(dir, "agent-auth.json"), "utf8")).failed.a);
  // 同じ失敗の event をもう一度（会話の取り直し）
  m.auth.observe("main", notice(1_000_100));
  assert.notEqual(m.auth.statusOf("a").reason, "会話で認証に失敗した");
  // 失敗と同じ turn の success の終わりでは消えない
  m.auth.observe("main", notice(1_000_200));
  m.auth.observe("main", turnOk(1_000_210));
  assert.equal(m.auth.statusOf("a").reason, "会話で認証に失敗した");
  m.auth.observe("main", turnOk(1_000_300));
  assert.notEqual(m.auth.statusOf("a").reason, "会話で認証に失敗した");
});

test("T-F: 切り替えの区切り（divider）より前の失敗は、新しい行に付かない", async () => {
  const m = make({ dir });
  m.auth.observe("main", { kind: "divider", at: 1_000_500 });
  m.auth.observe("main", notice(1_000_400)); // 切り替え前の process の遅れた失敗
  assert.notEqual(m.auth.statusOf("a").reason, "会話で認証に失敗した");
  m.auth.observe("main", notice(1_000_600)); // 切り替え後の今の失敗
  assert.equal(m.auth.statusOf("a").reason, "会話で認証に失敗した");
});

test("T-F: ログインの成功で消える。行を外すと消える", async () => {
  let end: ((id: string, ok: boolean) => void) | undefined;
  const m = make({ dir, onLoginEnd: (fn) => { end = fn; } });
  m.auth.observe("main", notice(1_000_100));
  end!("a", true);
  await until(() => m.auth.statusOf("a").status === "SIGNED_IN");
  m.auth.markAuthFailed("b");
  m.auth.forget("b");
  assert.ok(!JSON.parse(await readFile(join(dir, "agent-auth.json"), "utf8")).failed.b);
});

// 実際の確かめ（偽の実行 file）。terminal の行は置き場の env を渡さない
const FAKE = `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2).join(" ");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ a, cfg: process.env.CLAUDE_CONFIG_DIR ?? null, codex: process.env.CODEX_HOME ?? null, ant: process.env.ANTHROPIC_API_KEY ?? null }) + "\\n");
if (a === "auth status --json") { process.stdout.write(JSON.stringify({ loggedIn: true, email: "x@example.com", loginExpiresAt: process.env.FAKE_EXPIRES ?? null })); process.exit(0); }
if (a === "login status") process.exit(Number(process.env.FAKE_CODE ?? 0));
process.exit(2);
`;

test("T-L/T-X: 実際の確かめ。terminal の行は置き場の env を渡さず、own の行は渡す。loginExpiresAt が過去なら期限切れ。email は残らない", async () => {
  const bin = join(dir, "fake");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "package.json"), '{"type":"commonjs"}');
  const cl = join(bin, "claude");
  const cx = join(bin, "codex");
  await writeFile(cl, FAKE); await chmod(cl, 0o755);
  await writeFile(cx, FAKE); await chmod(cx, 0o755);
  const log = join(dir, "calls.log");
  const cdir = join(dir, "center");
  await mkdir(cdir, { recursive: true });
  const row = (id: string, kind: string, path: string, home: string) => ({ id, name: id, kind, path, createdAt: "2026-01-01T00:00:00.000Z", home, method: null });
  await writeFile(join(cdir, "agents.json"), JSON.stringify({ version: 2, agents: [row("a-t1", "claude", cl, "terminal"), row("a-o1", "claude", cl, "own"), row("a-x1", "codex", cx, "terminal"), row("a-m1", "claude", join(dir, "none"), "terminal")] }));
  const store = createNamedAgentStore({ dir: cdir, defaultHomes: { claude: join(dir, "hc"), codex: join(dir, "hx") }, check: async () => ({ ok: true, version: "1", resolvedPath: "" }) as never });
  mgr = createAgentLoginManager({ store, dir: cdir, baseEnv: { PATH: process.env.PATH ?? "", FAKE_LOG: log, FAKE_EXPIRES: "2020-01-01T00:00:00.000Z", CLAUDE_CONFIG_DIR: "/should/not/leak", ANTHROPIC_API_KEY: "k" }, defaultExecutable: () => join(dir, "none") });
  const auth = createAgentAuthState({
    dir: cdir,
    listIds: async () => (await store.list()).map((x) => x.id),
    probe: (id) => mgr!.probeAgentLogin(id),
    loginActive: (id) => mgr!.hasActiveAttempt(id),
  });
  auth.checkAll("startup");
  await until(() => ["a-t1", "a-o1", "a-x1", "a-m1"].every((id) => auth.statusOf(id).status !== "CHECKING"), 8000);
  const lines = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { a: string; cfg: string | null; codex: string | null; ant: string | null });
  assert.ok(lines.every((l) => l.cfg === null || l.cfg !== "/should/not/leak"));
  assert.ok(lines.every((l) => l.ant === null));
  const termCl = lines.filter((l) => l.a === "auth status --json" && l.cfg === null);
  assert.equal(termCl.length, 1, JSON.stringify(lines)); // terminal の claude 1 行 = env 無し
  assert.equal(lines.filter((l) => l.a === "auth status --json" && l.cfg !== null).length, 1, JSON.stringify([lines, auth.statusOf("a-o1")])); // own の行は置き場
  const cdx = lines.find((l) => l.a === "login status")!;
  assert.equal(cdx.codex, null);
  assert.equal(auth.statusOf("a-t1").status, "NEEDS_LOGIN");
  assert.match(auth.statusOf("a-t1").reason!, /期限が切れた/);
  assert.equal(auth.statusOf("a-x1").status, "SIGNED_IN");
  assert.deepEqual([auth.statusOf("a-m1").status, auth.statusOf("a-m1").reason], ["UNAVAILABLE", "実行 file が見つからない"]);
  assert.ok(!JSON.stringify(auth.statusOf("a-t1")).includes("example.com"));
  // 画面が一覧を読み続けても process は増えない
  const n = lines.length;
  for (let i = 0; i < 20; i++) auth.checkAll("list");
  await tick(200);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, n);
});

test("T-X: login（古い値）への対応表と新しい field。CHECKING・UNAVAILABLE は UNKNOWN", async () => {
  const { namedAgentView } = await import("../src/graphql/resolvers/query.js");
  const a = { id: "a-1", name: "n", kind: "claude", isDefault: false, createdAt: "", home: "terminal" } as never;
  const v = (status: string, reason: string | null = null, expiresAt: number | null = null) => namedAgentView(a, [], undefined, { status, reason, expiresAt, checkedAt: 7 } as never);
  assert.deepEqual(["SIGNED_IN", "NEEDS_LOGIN", "IN_PROGRESS", "CHECKING", "UNAVAILABLE"].map((s) => v(s).login), ["OK", "NONE", "IN_PROGRESS", "UNKNOWN", "UNKNOWN"]);
  const x = v("SIGNED_IN", null, 123);
  assert.deepEqual([x.loginStatus, x.loginExpiresAt, x.checkedAt, x.loginHome, x.isDefault], ["SIGNED_IN", 123, 7, "TERMINAL", false]);
});

test("hub の observe: 入れた event が見られる。観測が投げても配りは止まらない", async () => {
  const { createConversationHub } = await import("../src/conversation/conversation-hub.js");
  const { createBufferBudget } = await import("../src/conversation/buffer-budget.js");
  const seen: string[] = [];
  const hub = createConversationHub({ budget: createBufferBudget(), observe: (s, e) => { seen.push(`${s}:${e.kind}`); throw new Error("x"); } });
  const got: string[] = [];
  hub.subscribe("s", 0, hub.epoch, (d) => got.push((d as { kind: string }).kind));
  hub.push("s", { type: "event", event: { kind: "notice", level: "error", code: "auth_required", text: "t", at: 1, sessionId: "" } } as never);
  assert.deepEqual(seen, ["s:notice"]);
  assert.deepEqual(got, ["notice"]);
});

test("F1-0111 4: 印を付けた時より後の loginExpiresAt に替われば印を消す。loggedIn が true なだけ・期限が同じでは消さない。期限が無い時は今のまま", async () => {
  const results: Record<string, ProbeResult> = { a: { state: "in", expiresAt: 2_000_000 }, b: { state: "in", expiresAt: null } };
  const m = make({ results });
  await m.auth.check("a", true);
  await m.auth.check("b", true);
  m.auth.markAuthFailed("a");
  m.auth.markAuthFailed("b");
  await m.auth.check("a", false); // 同じ期限: 消さない
  await m.auth.check("b", false); // 期限が無い: 消さない
  assert.equal(m.auth.statusOf("a").status, "NEEDS_LOGIN");
  assert.equal(m.auth.statusOf("b").status, "NEEDS_LOGIN");
  results.a = { state: "in", expiresAt: 3_000_000 }; // 端末でログインし直した
  await m.auth.check("a", false);
  assert.equal(m.auth.statusOf("a").status, "SIGNED_IN");
});

test("F1-0111 6: loginMethod は行の method から導く。method の無い own の行は、確かめの時に貼り付けの token が在れば TOKEN", async () => {
  const { namedAgentView } = await import("../src/graphql/resolvers/query.js");
  const m = make({ pastedToken: (id) => id === "a" });
  await m.auth.check("a", true);
  await m.auth.check("b", true);
  const row = (id: string, method?: "browser" | "token" | null) => ({ id, name: id, kind: "claude" as const, isDefault: false, home: "own" as const, method });
  assert.equal(namedAgentView(row("a"), [], undefined, m.auth.statusOf("a")).loginMethod, "TOKEN");
  assert.equal(namedAgentView(row("b"), [], undefined, m.auth.statusOf("b")).loginMethod, null);
  assert.equal(namedAgentView(row("b", "browser"), [], undefined, m.auth.statusOf("b")).loginMethod, "BROWSER");
});
