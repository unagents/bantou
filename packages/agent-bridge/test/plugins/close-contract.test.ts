/**
 * 閉じる時の plugin の責任（docs/design/agent-plugins.md「閉じる時」）を、Claude・Codex の plugin で見る。
 *   1. 包みを通さない plugin だけの形: abort と close が続けて来ても、close() が返った時には、閉じる event と run_end を全部出し終えている
 *   2. 包みを通した形 + 止まらない本物の process: 上限の中で止め切り、閉じる event が終端より前に届く
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, type AgentHandle, type AgentPlugin, type RunEnd, type RunRequest, type RuntimeEvent } from "../../src/runtime/index.ts";
import { testDeps } from "../../src/runtime/testing/dummies.ts";
import { claudeManifest } from "../../src/plugins/claude/plugin.ts";
import { startInteractive as startClaude } from "../../src/plugins/claude/interactive.ts";
import { createCodexPlugin } from "../../src/plugins/codex/plugin.ts";
import { startInteractive as startCodex } from "../../src/plugins/codex/interactive.ts";

const TMP = mkdtempSync(join(tmpdir(), "close-contract-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (f: () => boolean, what: string, ms = 10_000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(5); } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// stdin を閉じられても SIGTERM を受けても終わらない偽の CLI。発言が来たら道具（Claude は subagent とその子も）を動かしたままにする
const HEAD = `import { createInterface } from "node:readline"; process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n"); createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l);`;
const CLAUDE = join(TMP, "claude.mjs");
writeFileSync(CLAUDE, `${HEAD}
  if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
  if (m.type === "user") {
    const a = (content, parent = null) => out({ type: "assistant", session_id: "s1", parent_tool_use_id: parent, message: { id: "m" + Math.random(), role: "assistant", content } });
    out({ type: "system", subtype: "init", session_id: "s1" });
    a([{ type: "tool_use", id: "main", name: "Bash", input: {} }]);
    a([{ type: "tool_use", id: "agent", name: "Agent", input: {} }]);
    out({ type: "system", subtype: "task_started", session_id: "s1", task_id: "task", tool_use_id: "agent", task_type: "local_agent", is_backgrounded: false });
    a([{ type: "tool_use", id: "child", name: "Bash", input: {} }], "agent");
  } });`);
const CODEX = join(TMP, "codex.mjs");
writeFileSync(CODEX, `${HEAD}
  if (m.method === "initialize") out({ id: m.id, result: { userAgent: "x" } });
  if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "th" } } });
  if (m.method === "turn/start") { out({ id: m.id, result: { turn: { id: "tu" } } }); out({ method: "turn/started", params: { threadId: "th", turn: { id: "tu" } } });
    out({ method: "item/started", params: { threadId: "th", turnId: "tu", item: { type: "commandExecution", id: "main", command: "ls", cwd: "/tmp", status: "inProgress" } } }); }
  });`);

const plugins: Record<string, { plugin: AgentPlugin; tools: string[]; tasks: string[] }> = {
  claude: {
    plugin: { manifest: claudeManifest, create: (deps) => ({ probe: async () => ({ available: true }), start: (r, s) => startClaude({ ...deps, fs: { ...deps.fs, exists: async () => true }, claudePath: process.execPath, prefixArgs: [CLAUDE], contextPoll: false }, r, s) }) },
    tools: ["agent", "child", "main"], tasks: ["task"],
  },
  codex: {
    plugin: { manifest: createCodexPlugin().manifest, create: (deps) => ({ probe: async () => ({ available: true }), start: (r, s) => startCodex({ approval: deps.approval, codexPath: process.execPath, prefixArgs: [CODEX] }, r, s) }) },
    tools: ["main"], tasks: [],
  },
};
const request = (over: Partial<RunRequest>): RunRequest => ({
  mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, ...over,
});
const read = (h: AgentHandle) => { const seen: RuntimeEvent[] = []; const done = (async () => { for await (const e of h.events) seen.push(e); })(); return { seen, done }; };
const calls = (seen: RuntimeEvent[]) => seen.flatMap((e) => (e.kind === "tool_call" ? [e.toolUseId] : []));
const closedTools = (seen: RuntimeEvent[]) => seen.flatMap((e) => (e.kind === "tool_result" && e.outcome === "interrupted" ? [e.toolUseId] : [])).sort();
const closedTasks = (seen: RuntimeEvent[]) => seen.flatMap((e) => (e.kind === "task" && e.phase === "notification" ? [e.taskId] : []));

for (const [name, { plugin, tools, tasks }] of Object.entries(plugins)) describe(`closing: ${name}`, () => {
  const LIMIT = 1500; // 止める段は 900ms で SIGTERM、1200ms で SIGKILL
  const begin = async (start: (r: RunRequest, s: AbortSignal) => AgentHandle) => {
    const ac = new AbortController();
    let pid = 0;
    const h = start(request({ closeGraceMs: LIMIT, hooks: { onSpawn: (p) => { pid = p.pid; } } }), ac.signal);
    const r = read(h);
    assert.equal((await h.send({ text: "go" })).accepted, true);
    await until(() => calls(r.seen).length === tools.length, "道具が動いている");
    return { h, ac, r, pid: () => pid };
  };

  it("plugin だけ: abort に続く close() は、閉じる event と run_end を全部出し終えてから返る（すぐ返らない）", async () => {
    const t = await begin((r, s) => plugin.create(testDeps()).start(r, s));
    t.ac.abort();
    await Promise.all([t.h.close(), t.h.close()]);
    await sleep(0); // 読む側の microtask だけを待つ
    assert.equal(t.r.seen.at(-1)?.kind, "run_end");
    assert.equal(t.r.seen.filter((e) => e.kind === "run_end").length, 1);
    assert.deepEqual(closedTools(t.r.seen), tools);
    assert.deepEqual(closedTasks(t.r.seen), tasks);
    assert.equal(alive(t.pid()), false);
  });

  it("包みを通す: stdin を閉じても SIGTERM でも終わらない process を上限の中で止め、閉じる event は cancelled の終端より前に届く", async () => {
    const t = await begin((r, s) => createRegistry([plugin]).create(plugin.manifest.id, testDeps()).start(r, s));
    const t0 = Date.now();
    await t.h.close();
    const ms = Date.now() - t0;
    await t.r.done;
    const end = t.r.seen.at(-1) as RunEnd;
    assert.equal(end.kind, "run_end");
    assert.equal(end.result.outcome, "cancelled");
    assert.ok(end.result.providerSessionId, "plugin の run_end の項目が残る = 上限で打ち切った終端でない");
    assert.ok(ms < LIMIT, `${ms}ms`);
    assert.deepEqual(closedTools(t.r.seen), tools);
    assert.deepEqual(closedTasks(t.r.seen), tasks);
    assert.equal(alive(t.pid()), false);
  });
});
