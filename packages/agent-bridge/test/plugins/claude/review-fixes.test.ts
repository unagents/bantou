/** review の直しの test（#5）: 起動前の abort、detached・SIGKILL・pipe の破棄・onExit、MCP の headers、AUTH_RE。実際の process で確かめる。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createRegistry, type RunEnd, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { testDeps, baseRequest } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { buildMcpConfig, createClaudePlugin } from "../../../src/plugins/claude/index.ts";
import { AUTH_RE } from "../../../src/plugins/claude/errors.ts";

let dir = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const exists = (p: string) => access(p).then(() => true, () => false);
async function script(name: string, body: string): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, `#!${process.execPath}\nconst fs=require("fs");\nif(process.env.MARK)fs.writeFileSync(process.env.MARK,String(process.pid));\n${body}\n`);
  await chmod(p, 0o755);
  return p;
}
async function drive(exe: string, over: Record<string, unknown> = {}, env: Record<string, string> = {}, signal = new AbortController().signal, delayMs = 0) {
  const plugin = createClaudePlugin({ findExecutable: async () => { if (delayMs) await sleep(delayMs); return exe; } });
  const h = createRegistry([plugin]).create("claude", testDeps()).start({ ...baseRequest(plugin), cwd: dir, env: { PATH: process.env.PATH ?? "", ...env }, ...over } as never, signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  await h.close();
  return { evs, end: (evs.at(-1) as RunEnd).result };
}
const waitDead = async (pid: number, ms = 4000) => { const t = Date.now(); while (alive(pid) && Date.now() - t < ms) await sleep(50); return !alive(pid); };

before(async () => { dir = await mkdtemp(join(tmpdir(), "bantou-claude-review-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

describe("worker: process の扱い", () => {
  it("detached: 子は自分の group の leader（pgid == pid）", async () => {
    const exe = await script("hang", `setInterval(()=>{},1000);`);
    let pid = 0; let pgid = "";
    const hooks = { onSpawn: (p: { pid: number }) => { pid = p.pid; pgid = execFileSync("ps", ["-o", "pgid=", "-p", String(p.pid)]).toString().trim(); } };
    const { end } = await drive(exe, { hooks, timeoutMs: 400 });
    assert.equal(end.outcome, "error");
    assert.equal(pgid, String(pid));
    assert.notEqual(pgid, String(process.pid));
  });
  it("時間切れは SIGKILL（SIGTERM を無視する子も死ぬ）", async () => {
    const exe = await script("stubborn", `process.on("SIGTERM",()=>{});setInterval(()=>{},1000);`);
    let pid = 0;
    const { end } = await drive(exe, { timeoutMs: 300, hooks: { onSpawn: (p: { pid: number }) => { pid = p.pid; } } });
    assert.equal(end.error?.code, "timed_out");
    assert.equal(await waitDead(pid), true, "子が残った");
  });
  it("exit の後に pipe を握る孫: closeGraceMs で pipe を破棄して返る", async () => {
    const gcf = join(dir, "gc.pid");
    const exe = await script("gc", `const g=require("child_process").spawn("sleep",["30"],{stdio:["ignore","inherit","inherit"]});fs.writeFileSync(${JSON.stringify(gcf)},String(g.pid));process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"s",result:"ok"})+"\\n");process.exit(0);`);
    const t0 = Date.now();
    const { end } = await drive(exe, { closeGraceMs: 300, timeoutMs: 20000 });
    const took = Date.now() - t0;
    try { assert.equal(end.outcome, "ok"); assert.ok(took < 5000, `pipe を待って ${took}ms かかった`); }
    finally { try { process.kill(Number(await readFile(gcf, "utf8"))); } catch { /* 既に無い */ } }
  });
  it("onExit は終端の前に 1 回", async () => {
    const exe = await script("ok", `process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"s",result:"ok"})+"\\n");`);
    let n = 0;
    const { end } = await drive(exe, { hooks: { onExit: () => { n++; } } });
    assert.equal(end.outcome, "ok");
    assert.equal(n, 1);
  });
});

describe("起動前の abort の競り合い（実 process）", () => {
  it("worker: 実行 file の解決中に abort → 子を起こさず cancelled 1 回", async () => {
    const mark = join(dir, "started-w");
    const exe = await script("mark-w", `setInterval(()=>{},1000);`);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const { evs, end } = await drive(exe, {}, { MARK: mark }, ac.signal, 300);
    await sleep(500);
    assert.equal(end.outcome, "cancelled");
    assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
    assert.equal(await exists(mark), false, "遅れて子が起きた: " + (await readFile(mark, "utf8").catch(() => "")));
  });
  it("worker: spawn の直後（onSpawn の中）で abort → 子が残らない", async () => {
    const exe = await script("hang2", `setInterval(()=>{},1000);`);
    const ac = new AbortController();
    let pid = 0;
    const { end } = await drive(exe, { hooks: { onSpawn: (p: { pid: number }) => { pid = p.pid; ac.abort(); } } }, {}, ac.signal);
    assert.equal(end.outcome, "cancelled");
    assert.equal(await waitDead(pid), true, "子が残った");
  });
  it("対話: 実行 file の解決中に abort → 子を起こさず cancelled", async () => {
    const mark = join(dir, "started-i");
    const exe = await script("mark-i", `setInterval(()=>{},1000);`);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const { end } = await drive(exe, { mode: "interactive", input: { text: "hi" } }, { MARK: mark }, ac.signal, 300);
    await sleep(500);
    assert.equal(end.outcome, "cancelled");
    assert.equal(await exists(mark), false, "遅れて子が起きた: " + (await readFile(mark, "utf8").catch(() => "")));
  });
});

describe("MCP・AUTH_RE", () => {
  it("buildMcpConfig: http の headers・stdio の env と args を載せる", () => {
    const j = JSON.parse(buildMcpConfig([
      { name: "h", type: "http", url: "http://x/mcp", headers: { A: "b" } } as never,
      { name: "s", type: "stdio", command: "c", args: ["1"], env: { K: "v" } } as never,
    ]));
    assert.deepEqual(j.mcpServers.h, { type: "http", url: "http://x/mcp", headers: { A: "b" } });
    assert.deepEqual(j.mcpServers.s, { command: "c", args: ["1"], env: { K: "v" } });
  });
  it("AUTH_RE: 認証切れに当たり、上限・model の拒否には当たらない", () => {
    for (const t of ["authentication_failed", "Not logged in", "Please run /login", "Invalid API key"]) assert.ok(AUTH_RE.test(t), t);
    for (const t of ["Claude AI usage limit reached", "rate_limit_error", "model: x does not exist or you do not have access", "Prompt is too long"]) assert.ok(!AUTH_RE.test(t), t);
  });
});
