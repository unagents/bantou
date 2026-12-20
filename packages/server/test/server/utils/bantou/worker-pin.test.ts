// 固定: pluginId の無い launch / reply が、偽の claude に何を渡し、cap へ何を返すか（共有の入口へ替える前後で同じである事）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { dropStateStore, stateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";
import { WORKER_GUIDE } from "../../../../server/utils/bantou/prompts";
import { WORKER_SCHEMA_JSON } from "../../../../server/utils/bantou/result";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import type { Tracker } from "../../../../server/utils/bantou/tracker";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const mode = process.env.FAKE_MODE || "ok";
fs.appendFileSync(process.env.FAKE_REC, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("FAKE_") || k === "BANTOU_WORKER_ID" || k === "PINVAR")) }) + "\\n");
const line = (o) => console.log(JSON.stringify(o));
const res = (o) => line({ type: "result", subtype: "success", session_id: "sess-out", result: "r", ...o });
if (mode === "ok") { line({ type: "system" }); res({ structured_output: { lastType: "report", status: "success", content: "done" } }); }
else if (mode === "ask") res({ structured_output: { lastType: "message", status: "ask", content: "q?" } });
else if (mode === "nostruct") res({});
else if (mode === "badshape") res({ structured_output: { lastType: "report", status: "ask", content: "x" } });
else if (mode === "nocontent") res({ structured_output: { lastType: "report", status: "success" } });
else if (mode === "stderr") { console.error("boom\\n"); process.exit(1); }
else if (mode === "code") process.exit(3);
else if (mode === "signal") process.kill(process.pid, "SIGTERM");
else if (mode === "missing") { console.error("No conversation found with session ID: x"); process.exit(1); }
else if (mode === "usage1") res({ structured_output: { lastType: "report", status: "success", content: "u" }, usage: { iterations: [{ input_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 }] } });
else if (mode === "errtext") { res({ is_error: true, result: "Prompt is too long" }); process.exit(1); }
else if (mode === "slow") { process.on("SIGTERM", () => { if (process.env.FAKE_IGNORE_TERM) return; process.exit(0); }); setInterval(() => {}, 1000); }
`;

interface Rig { ws: string; rec: string; sent: Array<{ body: CapMessage | CapReport }>; events: string[]; deps: WorkerDeps; input: WorkerRunInput; claude: string; cleanup(): Promise<void> }

async function rig(mode: string, over: Partial<Config["session"]> = {}): Promise<Rig> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-pin-"));
  const claude = join(ws, "fake-claude");
  await writeFile(claude, FAKE);
  await chmod(claude, 0o755);
  const rec = join(ws, "rec.jsonl");
  const config: Config = {
    workspace: join(ws, "w"),
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude, maxParallel: 2, env: { FAKE_MODE: mode, FAKE_REC: rec, PINVAR: "pv" }, ...over },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
  };
  const sent: Rig["sent"] = [];
  const events: string[] = [];
  const deps: WorkerDeps = {
    config, agents: createAgentHost({ config, log: () => {} }), mcpUrl: () => "http://127.0.0.1:7902/mcp",
    sendToCap: async (_to, body) => { sent.push({ body }); events.push("send"); },
    running: { add: () => void events.push("add"), setPid: () => void events.push("pid"), remove: () => void events.push("remove") },
    makeTracker: (): Tracker => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: (m) => { if (process.env.PINDBG) console.log("LOG " + m); },
  };
  const input: WorkerRunInput = { workerId: "w-pin1", dir: join(config.workspace, "cap-main", "w-pin1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c", model: "sonnet", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "P" };
  return { ws, rec, sent, events, deps, input, claude, cleanup: async () => { dropStateStore(config.workspace); await rm(ws, { recursive: true, force: true }); } };
}
const recs = async (r: Rig) => (await readFile(r.rec, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; cwd: string; env: Record<string, string> });
const logOf = async (r: Rig) => (await readFile(join(dirname(r.input.dir), "jsonl", `${r.input.workerId}.jsonl`), "utf8")).split("\n");
// 子が起動して signal の handler を付け終わるまで待つ（rec が書かれた後、少し置く）
const started = async (r: Rig) => { for (let i = 0; i < 100 && !r.events.includes("pid"); i++) await new Promise((x) => setTimeout(x, 50)); await new Promise((x) => setTimeout(x, 700)); };
const run = async (r: Rig, kind: "launch" | "reply" = "launch", input = r.input) => { await createWorkerJob(r.deps, input, kind).start(); };

test("pin: launch(new) の argv・env・cwd・log・running・state・cap への report", async () => {
  const r = await rig("ok");
  try {
    await run(r);
    const [c] = await recs(r);
    assert.equal(c.argv[0], "-p");
    assert.ok(c.argv.includes("--session-id") && c.argv.includes(r.input.sessionId));
    assert.ok(!c.argv.includes("--resume"));
    assert.equal(c.argv[c.argv.indexOf("--model") + 1], "sonnet");
    assert.equal(c.argv.at(-1), "P");
    assert.equal(c.cwd, await (await import("node:fs/promises")).realpath(r.input.dir));
    assert.equal(c.env.FAKE_MODE, "ok");
    assert.equal(c.env.PINVAR, "pv");
    assert.equal(c.env.BANTOU_WORKER_ID ?? Object.values(c.env).find((v) => v === "w-pin1"), "w-pin1");
    const lines = await logOf(r);
    assert.match(lines[0], /^# \d{4}-\d\d-\d\dT[\d:.]+Z mode=new session=11111111-1111-4111-8111-111111111111$/);
    assert.deepEqual(lines.slice(1, -1).map((l) => JSON.parse(l).type), ["system", "result"]);
    assert.equal(lines.at(-1), "");
    assert.equal(r.events[0], "add");
    assert.equal(r.events[1], "pid");
    assert.equal(r.events.filter((e) => e === "send").length, 1);
    assert.deepEqual(r.events.filter((e) => e !== "pid"), ["add", "send", "remove"]);
    assert.deepEqual(r.sent[0].body, { status: "success", content: "done" });
    const st = (await stateStore(r.deps.config.workspace).findByWorkerId("w-pin1"))!.state;
    assert.equal(st.session_id, "sess-out");
    assert.equal(st.model, "sonnet");
    assert.equal(st.agent_selection, undefined);
    assert.equal(st.provider_session_id, undefined);
    assert.equal(typeof st.last_finished_at, "string");
  } finally { await r.cleanup(); }
});

test("pin: reply(resume) は --resume と state の session、log は追記で mode=resume の行が足される", async () => {
  const r = await rig("ok");
  try {
    await run(r);
    const hit = (await stateStore(r.deps.config.workspace).findByWorkerId("w-pin1"))!;
    await run(r, "reply", resumeInput(hit, "R"));
    const cs = await recs(r);
    assert.equal(cs[1].argv[cs[1].argv.indexOf("--resume") + 1], "sess-out");
    assert.ok(!cs[1].argv.includes("--session-id"));
    assert.equal(cs[1].argv.at(-1), "R");
    const heads = (await logOf(r)).filter((l) => l.startsWith("# "));
    assert.equal(heads.length, 2);
    assert.match(heads[1], /mode=resume session=sess-out$/);
  } finally { await r.cleanup(); }
});

const fails: Array<[string, string | RegExp]> = [
  ["stderr", "worker が最後の出力を返さずに終わった: boom"],
  ["code", "worker が最後の出力を返さずに終わった: 終了コード 3"],
  ["signal", "worker が最後の出力を返さずに終わった: signal SIGTERM で終了"],
  ["errtext", "worker が最後の出力を返さずに終わった: 終了コード 1: Prompt is too long"],
  ["nostruct", "worker の最後の出力に structured_output が無い"],
  ["badshape", "worker の最後の出力の lastType / status の組が不正: lastType=report status=ask"],
];
for (const [mode, text] of fails) {
  test(`pin: 失敗の文 ${mode}`, async () => {
    const r = await rig(mode);
    try {
      await run(r);
      assert.equal(r.sent.length, 1);
      const b = r.sent[0].body as CapReport;
      assert.equal(b.status, "failed");
      assert.equal(b.content, text);
    } finally { await r.cleanup(); }
  });
}

test("pin: 失敗の文 nocontent（content が無い）は、共有の検査の文のまま failed が 1 回だけ出て、理由（content）が分かる", async () => {
  const r = await rig("nocontent");
  try {
    await run(r);
    assert.equal(r.sent.length, 1);
    const b = r.sent[0].body as CapReport;
    assert.equal(b.status, "failed");
    assert.ok(b.content.includes("content"), b.content);
    assert.ok(!("session-id" in b));
  } finally { await r.cleanup(); }
});

test("pin: ask は session-id つきの message", async () => {
  const r = await rig("ask");
  try {
    await run(r);
    assert.deepEqual(r.sent[0].body, { "session-id": "sess-out", status: "ask", content: "q?" });
  } finally { await r.cleanup(); }
});

test("pin: session が無い resume は同じ失敗の文（cap の側で launch し直す）で 1 回だけ返る", async () => {
  const r = await rig("missing");
  try {
    await run(r, "launch", { ...r.input, mode: "resume" });
    assert.equal(r.sent.length, 1);
    assert.equal((r.sent[0].body as CapReport).content, "worker が最後の出力を返さずに終わった: No conversation found with session ID: x");
  } finally { await r.cleanup(); }
});

test("pin: usage が片方だけでも state・結果は同じ（今は state に usage を持たない）", async () => {
  const r = await rig("usage1");
  try {
    await run(r);
    assert.deepEqual(r.sent[0].body, { status: "success", content: "u" });
    const st = (await stateStore(r.deps.config.workspace).findByWorkerId("w-pin1"))!.state as unknown as Record<string, unknown>;
    assert.ok(!("usage" in st));
  } finally { await r.cleanup(); }
});

test("pin: 時間切れはすぐ SIGKILL。failed を 1 回", async () => {
  const r = await rig("slow", { timeoutMs: 300 });
  try {
    const t0 = Date.now();
    await run(r);
    assert.ok(Date.now() - t0 < 2500);
    assert.equal(r.sent.length, 1);
    assert.equal((r.sent[0].body as CapReport).content, "worker が最後の出力を返さずに終わった: タイムアウト (300ms)");
    assert.equal(r.events.at(-1), "remove");
  } finally { await r.cleanup(); }
});

test("pin: 中止は SIGTERM（応じる子は即終わる）。結果は cap へ送らない。running は消える", async () => {
  const r = await rig("slow");
  try {
    const job = createWorkerJob(r.deps, r.input, "launch");
    const p = job.start();
    await started(r);
    const t0 = Date.now();
    job.abort();
    await p;
    assert.ok(Date.now() - t0 < 2500);
    assert.equal(r.sent.length, 0);
    assert.equal(r.events.at(-1), "remove");
  } finally { await r.cleanup(); }
});

test("pin: 中止で SIGTERM を無視する子は 3 秒後に SIGKILL", async () => {
  const r = await rig("slow");
  r.deps.config.session.env = { ...r.deps.config.session.env, FAKE_IGNORE_TERM: "1" };
  try {
    const job = createWorkerJob(r.deps, r.input, "launch");
    const p = job.start();
    await started(r);
    const t0 = Date.now();
    job.abort();
    await p;
    const dt = Date.now() - t0;
    assert.ok(dt >= 2800 && dt < 5500, `dt=${dt}`);
    assert.equal(r.sent.length, 0);
  } finally { await r.cleanup(); }
});

test("pin: argv の全体（extraArgs・workerArgs・model・tools・mcp・指示・schema）と子の env の key", async () => {
  const r = await rig("ok", { extraArgs: ["--x", "1"], allowedTools: ["Read"], disallowedTools: ["Write"], permissionMode: "acceptEdits" });
  try {
    await run(r, "launch", { ...r.input, workerArgs: ["--effort", "low"] });
    const [c] = await recs(r);
    const settings = JSON.stringify({ sandbox: { enabled: false }, enabledPlugins: { "remember@claude-plugins-official": false } });
    const mcp = JSON.stringify({ mcpServers: { bantou: { type: "http", url: "http://127.0.0.1:7902/mcp", headers: { "x-bantou-worker-id": "w-pin1" } } } });
    assert.deepEqual(c.argv, ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Read", "mcp__bantou__bash", "mcp__bantou__prepare_workspace", "--disallowedTools", "Write", "Bash(git clone:*)", "--settings", settings, "--setting-sources", "project,local", "--mcp-config", mcp, "--append-system-prompt", WORKER_GUIDE, "--json-schema", WORKER_SCHEMA_JSON, "--x", "1", "--effort", "low", "--model", "sonnet", "--session-id", "11111111-1111-4111-8111-111111111111", "--", "P"]);
    assert.deepEqual(Object.keys(c.env).sort(), ["BANTOU_WORKER_ID", "FAKE_MODE", "FAKE_REC", "PINVAR"]);
  } finally { await r.cleanup(); }
});
