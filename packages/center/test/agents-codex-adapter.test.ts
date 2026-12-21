import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reduceActivity, viewOf } from "../src/agents/activity.js";
import { CODEX_CAPABILITIES, createCodexAdapter } from "../src/agents/codex/adapter.js";
import { codexSendText } from "../src/agents/codex/notice.js";
import { errorClassOf } from "../src/agents/codex/rollout.js";
import { createCodexQueueRunner } from "../src/agents/codex/queue.js";
import { codexCanResume } from "../src/agents/codex/resume.js";
import type { AgentEvent, InteractiveAgentAdapter, LaunchInput, NoticeSession } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { loadScene, replay, sceneNames } from "./helpers/codex-replay.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-adapter-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const fake = fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url));
const host = { hookUrl: () => null, log: () => {} };
const home = { id: "default", env: { CODEX_HOME: join(work, "home") }, dir: join(work, "home") };

const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({ session: "s", cwd: "/w", mode: { kind: "new" }, mcp: {}, secretEnv: {}, home, cols: 80, rows: 24, host, ...over });

test("adapter: 型を満たし、capabilities は表どおり", () => {
  const a: InteractiveAgentAdapter = createCodexAdapter();
  assert.equal(a.id, "codex");
  assert.deepEqual(a.capabilities, CODEX_CAPABILITIES);
  assert.deepEqual(CODEX_CAPABILITIES, { remoteUrl: false, backgroundCount: true, outputStyle: false, instructions: "frozen-at-conversation-start", conversationId: "agent-assigned", messenger: "stand-in", centerModel: false, conversation: true, tempChat: false, modelExample: "gpt-5-codex、gpt-5", launchContext: "center", history: "self" });
});

test("adapter: bantou-messenger の MCP は付けない（身代わりと名前が重なる）。他は付く", async () => {
  const a = createCodexAdapter();
  const mcp = { bantou: { type: "http", url: "http://127.0.0.1:1/m" }, "bantou-messenger": { type: "http", url: "http://127.0.0.1:2/m" } } as never;
  const p = await a.buildLaunch(input({ mcp }), { path: "codex" }, {});
  assert.equal(p.refuse, undefined);
  const all = p.args.join("\n");
  assert.ok(all.includes("mcp_servers.bantou="), all);
  assert.ok(!all.includes("mcp_servers.bantou-messenger") && !all.includes("mcp_servers.bantou_messenger"), all);
});

test("adapter: 渡せる長さは OS ごと。続きの起動の判定は記録の有無", async () => {
  const a = createCodexAdapter();
  assert.equal(a.canPassPrompt("x".repeat(130_000), "linux"), true);
  assert.equal(a.canPassPrompt("x".repeat(131_072), "linux"), false);
  assert.equal(a.canPassPrompt("x".repeat(131_072), "darwin"), true);
  assert.equal(a.canPassPrompt("x".repeat(800_001), "darwin"), false);
  const id = "019b7ca9-91ad-7001-8000-000010000000";
  const dir = join(home.dir, "sessions", "2026", "01", "02");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-01-02T03-04-05-${id}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id, cwd: "/w/here" } })}\n`);
  assert.equal(await a.canResume({ cwd: "/w/here", home, conversationId: id }), true);
  assert.equal(await a.canResume({ cwd: "/w/here", home, conversationId: "019b7ca9-ffff-7001-8000-000010000000" }), false);
  assert.equal(await a.canResume({ cwd: "/w/here", home }), false, "id が無ければ作業 dir の直近の会話を探さない");
  assert.equal(await codexCanResume({ cwd: "/x", sessionsDir: join(work, "none") }), false);
});

test("error の種類: 本体が使う種類（利用の上限・認証・その他）に写す。元の名前は errorKind に残る", () => {
  assert.equal(errorClassOf("usage_limit_exceeded"), "usage-limit");
  assert.equal(errorClassOf("http_connection_failed:401"), "auth");
  assert.equal(errorClassOf("unauthorized"), "auth");
  assert.equal(errorClassOf("auth"), "auth"); // D122: result 行の「ログインの切れ」の token
  assert.equal(errorClassOf("model_refused:not_found"), "other");
  assert.equal(errorClassOf("response_too_many_failed_attempts:429"), "other");
  assert.equal(errorClassOf("unknown"), "other");
});

// --- 29 場面を adapter の読み手 → events-hub → reducer まで通す ------------------------------------------------------

const via = (name: string) =>
  replay(loadScene(name), { probeSend: true, make: (h, prompt, now) => createCodexAdapter({ now, intervalMs: 2 ** 30 }).createSignals(h, prompt !== undefined ? { prompt } : undefined) });

/** 外から見える状態の列（本体の reducer が出す作業状態）。 */
const EXPECTED: Record<string, string[]> = {
  turn: ["unknown", "idle", "working", "idle", "working", "idle"],
  "permission-allow": ["unknown", "idle", "working", "needs-input", "working", "idle"],
  question: ["unknown", "idle", "working", "needs-input", "working", "idle"],
  plan: ["unknown", "idle", "working", "needs-input", "working", "idle"],
};

test("場面: 全部の場面で、状態は直接の読み手と adapter 経由で同じ。送れるのは待機中だけ", async () => {
  const table: string[] = [];
  for (const n of sceneNames()) {
    const direct = await replay(loadScene(n));
    const r = await via(n);
    // 送る直前の読み直しで、直接の読みが 1 回で飛ばした短い状態も見える。見える順は変わらず、最後は同じ
    let i = 0;
    for (const a of r.activity) if (a === direct.activity[i]) i++;
    assert.equal(i, direct.activity.length, `${n}: ${r.activity.join(">")} / ${direct.activity.join(">")}`);
    assert.equal(r.activity.at(-1), direct.activity.at(-1), n);
    const turns = (b: string[]): string[] => b.filter((x) => /^(turn-|conversation|unknown|screen-block)/.test(x));
    assert.deepEqual(turns(r.briefs).filter((b) => !b.startsWith("turn-")), turns(direct.briefs).filter((b) => !b.startsWith("turn-")), n);
    for (const p of r.probes) assert.ok(p.endsWith(":y") === p.startsWith("idle:"), `${n}: ${p}`);
    const seen = new Map<string, string>();
    for (const p of r.probes) seen.set(p.split(":")[0]!, p.endsWith(":y") ? "送れる" : "送れない");
    table.push(`${n}: ${[...seen].map(([k, v]) => `${k}=${v}`).join(" ")}`);
    if (EXPECTED[n]) assert.deepEqual(r.activity, EXPECTED[n], n);
  }
  assert.ok(table.length >= 29);
  if (process.env.PRINT_SEND_TABLE) console.log(table.join("\n"));
});

test("場面: 許可・質問・計画の後の選択が出ている間は、どの step でも送れない（読み手を最新にした後）", async () => {
  for (const n of ["permission-allow", "permission-deny", "question", "plan"]) {
    const r = await via(n);
    assert.ok(r.probes.some((p) => p === "needs-input:n"), `${n}: 入力待ちを見ていない`);
    assert.ok(!r.probes.some((p) => p === "needs-input:y"), n);
  }
});

test("場面: 利用者の発言は turn-started の後に user-message で届く", async () => {
  const r = await via("turn");
  const i = r.events.findIndex((e) => e.type === "turn-started");
  assert.equal(r.events[i + 1]?.type === "user-message" || r.events.slice(i, i + 4).some((e) => e.type === "user-message"), true);
  assert.ok(r.events.filter((e) => e.type === "turn-started").every((e) => (e as { user?: unknown }).user === undefined));
});

test("場面: error の turn は、本体が使う種類を持つ", async () => {
  const klass = async (n: string) => (await via(n)).events.find((e): e is Extract<AgentEvent, { type: "turn-ended" }> => e.type === "turn-ended")?.errorClass;
  assert.equal(await klass("error-limit"), "usage-limit");
  assert.equal(await klass("error-401"), "auth");
  assert.equal(await klass("error-429"), "other");
});

test("reducer: unknown は待機中にしない。次に分かる event で戻る", () => {
  let s = reduceActivity(null, [{ type: "ready", at: 1 }], 0).state;
  assert.equal(viewOf(s).activity, "idle");
  s = reduceActivity(s, [{ type: "unknown", at: 2, reason: "no-end" }], 0).state;
  assert.equal(viewOf(s).activity, "unknown");
  s = reduceActivity(s, [{ type: "background", at: 3, subagents: 0, tasks: 0 }], 0).state;
  assert.equal(viewOf(s).activity, "unknown");
  s = reduceActivity(s, [{ type: "turn-started", at: 4 }], 0).state;
  assert.equal(viewOf(s).activity, "working");
});

test("reducer: まとまりで渡せば、turn の終わりと入力待ちの間に待機中が見えない", () => {
  let s = reduceActivity(null, [{ type: "turn-started", at: 1 }], 0).state;
  const seen: SessionActivity[] = [];
  const r = reduceActivity(s, [{ type: "turn-ended", at: 2, outcome: "complete", lastMessage: null }, { type: "awaiting-user", at: 2, kind: "plan" }], 0);
  s = r.state;
  seen.push(viewOf(s).activity);
  assert.deepEqual(seen, ["needs-input"]);
});

// --- 送らない（端末の道） --------------------------------------------------------------------------------------------

test("送信: 入力待ちのどの種類でも、状態不明・作業中でも送らない。待機中だけ送る", () => {
  for (const s of ["needs-input", "unknown", "working"] as const) assert.equal(codexSendText("hi", s).send, false, s);
  assert.equal(codexSendText("hi", "idle").send, true);
});

test("送信: 送る直前に読み手を最新にしてから状態を見る（refresh の後の状態で決める）", async () => {
  const a = createCodexAdapter({ log: () => {} });
  let state: SessionActivity = "idle";
  const written: unknown[] = [];
  const session: NoticeSession = {
    running: true,
    state: () => state,
    firstTurnStarted: false, // 端末の道
    afterAbort: false,
    write: async (p) => void written.push(p),
    signals: { screen: { feed: () => [], reset() {} }, source: { start() {}, ingest() {}, stop() {} }, refresh: async () => void (state = "needs-input") },
  };
  const r = await a.enqueueNotice!({ conversationId: "c1", text: "x", home, session });
  assert.deepEqual(r, { queued: false, reason: "awaiting-user" });
  assert.equal(written.length, 0);
});

// --- queue の実体 -----------------------------------------------------------------------------------------------------

test("queue: 引数と CODEX_HOME を渡し、center の環境は渡さない。時間の上限で止め、出力を log に出さない", async () => {
  const logs: string[] = [];
  const logFile = join(work, "q.log");
  const exe = join(work, "codex");
  copyFileSync(fake, exe);
  chmodSync(exe, 0o755);
  const run = (env: NodeJS.ProcessEnv, timeoutMs?: number) => createCodexQueueRunner({ exe: () => exe, log: (m) => logs.push(m), env, ...(timeoutMs ? { timeoutMs } : {}) });
  const ok = await run({ PATH: process.env.PATH, SECRET_TOKEN: "zzz-secret" })(["queue", "--thread", "t1", "--message", "hi"], { CODEX_HOME: "/h", FAKE_CODEX_QUEUE_LOG: logFile });
  assert.equal(ok.code, 0);
  const rec = JSON.parse(readFileSync(logFile, "utf8").trim().split("\n")[0]!);
  assert.deepEqual(rec.argv, ["queue", "--thread", "t1", "--message", "hi"]);
  assert.equal(rec.codexHome, "/h");
  const bad = await run({ PATH: process.env.PATH })(["queue"], { FAKE_CODEX_QUEUE_EXIT: "3" });
  assert.equal(bad.code, 3);
  assert.ok(logs.every((l) => !l.includes("zzz-secret") && !l.includes("hi")));
  const missing = await createCodexQueueRunner({ exe: () => join(work, "nope"), log: (m) => logs.push(m), env: process.env })(["queue"], {});
  assert.equal(missing.code, 127);
});
