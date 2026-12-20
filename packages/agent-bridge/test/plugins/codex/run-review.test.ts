// review の直し（AP6-5）の test。偽の app-server は fixtures/fake-codex-worker.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { createRegistry, type RunEnd, type RunRequest, type RuntimeEvent, type AgentDeps } from "@agent-hand/bantou-agent-bridge/runtime";
import { baseRequest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { codexCatalogWithModelList, createCodexPlugin, startCodexWorker, workerConfigArgs } from "../../../src/plugins/codex/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] };
const tmp = mkdtempSync(join(tmpdir(), "codex-review-"));
const f = (n: string) => join(tmp, n);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
process.on("exit", () => { if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }); });

type Logs = { debug: string[]; info: string[]; warn: string[]; error: string[] };
function depsWithLogs(extra: Partial<AgentDeps> = {}): { deps: AgentDeps; logs: Logs } {
  const logs: Logs = { debug: [], info: [], warn: [], error: [] };
  const mk = (k: keyof Logs) => (m: string, fields?: unknown) => void logs[k].push(fields === undefined ? m : `${m} ${JSON.stringify(fields)}`);
  return { deps: { ...testDeps(), logger: { debug: mk("debug"), info: mk("info"), warn: mk("warn"), error: mk("error") }, ...extra }, logs };
}

async function run(env: Record<string, string>, over: Partial<RunRequest> = {}, o: { deps?: AgentDeps; signal?: AbortSignal; fixed?: boolean } = {}) {
  const p = createCodexPlugin({ catalog, ...(o.fixed === false ? {} : { codexPath: process.execPath }), prefixArgs: [FAKE], rpcTimeoutMs: 1500 });
  const a = createRegistry([p]).create("codex", o.deps ?? testDeps());
  const h = a.start(baseRequest(p, { env, modelValue: "m1", ...over }), o.signal ?? new AbortController().signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  await h.close();
  const end = evs.filter((e): e is RunEnd => e.kind === "run_end");
  assert.equal(end.length, 1);
  return { evs, result: end[0].result };
}
const argv = (file: string): string[] => JSON.parse(readFileSync(file, "utf8"));
const mcpArg = (a: string[], name: string) => a.find((x) => x.startsWith(`mcp_servers.${name}=`));

describe("codex worker review fixes", () => {
  it("[1] resume + auth error is auth_missing (not session_missing)", async () => {
    assert.equal((await run({ FAKE_MODE: "auth-resume" }, { resumeRef: "th-x" })).result.error?.code, "auth_missing");
  });

  it("[2] MCP approval needs mcp__<server> in allowedTools; a name alone does not", async () => {
    const servers = [
      { name: "bantou", command: "srv" },
      { name: "memory", command: "srv" },
      { name: "other", command: "srv" },
    ];
    const go = async (policy: RunRequest["permissionPolicy"], tag: string) => {
      const file = f(`argv-${tag}.json`);
      const r = await run({ FAKE_MODE: "ok", FAKE_ARGVFILE: file }, { mcpServers: servers as never, permissionPolicy: policy });
      assert.equal(r.result.outcome, "ok");
      return argv(file);
    };
    const has = (a: string[], n: string) => mcpArg(a, n)?.includes('default_tools_approval_mode="approve"') === true;
    // 名前が bantou / memory でも、許す項目が無ければ付かない
    let a = await go({ mode: "default" }, "none");
    assert.ok(mcpArg(a, "bantou"));
    for (const n of ["bantou", "memory", "other"]) assert.equal(has(a, n), false, n);
    // 許す項目がある server だけ付く
    a = await go({ mode: "default", allowedTools: ["mcp__other"] }, "other");
    assert.equal(has(a, "other"), true);
    assert.equal(has(a, "bantou"), false);
    assert.equal(has(a, "memory"), false);
    // 道具ごとの指定は server に付けない（断る側）
    a = await go({ mode: "default", allowedTools: ["mcp__bantou__send"] }, "tool");
    assert.equal(has(a, "bantou"), false);
    // 似た名前の項目では付かない
    a = await go({ mode: "default", allowedTools: ["mcp__bantou-x", "bantou", "mcp__bantou_"] }, "spoof");
    assert.equal(has(a, "bantou"), false);
    // disallowedTools が同じ server を指していれば付けない
    a = await go({ mode: "default", allowedTools: ["mcp__other"], disallowedTools: ["mcp__other__danger"] }, "deny");
    assert.equal(has(a, "other"), false);
  });

  it("[2] interactive's name list is unchanged (toCodexMcp default)", () => {
    // approve を渡さない呼び方（対話）は名前の一覧のまま
    const { args } = workerConfigArgs({ ...baseRequest(createCodexPlugin({ catalog })), mcpServers: [{ name: "bantou", command: "x" }] as never, permissionPolicy: { mode: "default" } });
    assert.equal(args.some((x) => x.includes("approve")), false);
  });

  it("[3] inapplicable policy items are named once in the logger (and as a notice); nothing is loosened", async () => {
    const { deps, logs } = depsWithLogs();
    const th = f("th3.json");
    const r = await run({ FAKE_MODE: "ok", FAKE_THREADECHO: th }, { permissionPolicy: { mode: "plan", allowedTools: ["Bash", "mcp__x"], disallowedTools: ["Write"], sandbox: false } }, { deps });
    assert.equal(r.result.outcome, "ok");
    const w = logs.warn.filter((m) => m.includes("適用できない"));
    assert.equal(w.length, 1);
    assert.match(w[0], /allowedTools\(Bash\)/);
    assert.match(w[0], /disallowedTools/);
    assert.match(w[0], /sandbox/);
    assert.doesNotMatch(w[0], /mcp__x/);
    assert.equal(r.evs.filter((e) => e.kind === "notice" && (e as { code: string }).code === "policy_ignored").length, 1);
    // sandbox: false でも plan の read-only のまま
    assert.equal(JSON.parse(readFileSync(th, "utf8")).params.sandbox, "read-only");
    // 何も無ければ出さない
    const q = depsWithLogs();
    await run({ FAKE_MODE: "ok" }, { permissionPolicy: { mode: "default", allowedTools: ["mcp__x"] } }, { deps: q.deps });
    assert.equal(q.logs.warn.length, 0);
  });

  it("[4] ${VAR} is expanded from request.env only; unexpandable server is dropped, name-only notice", async () => {
    const { deps, logs } = depsWithLogs();
    const file = f("argv4.json");
    process.env.PROC_ONLY_SECRET = "PROC-SECRET-VALUE-1";
    try {
      const mcp = [
        { name: "viaproc", type: "http", url: "http://h/", headers: { "X-K": "tok-${PROC_ONLY_SECRET}" } },
        { name: "viareq", type: "http", url: "http://h/", headers: { "X-K": "tok-${REQ_SECRET}" } },
      ];
      const r = await run({ FAKE_MODE: "ok", FAKE_ARGVFILE: file, REQ_SECRET: "REQ-SECRET-VALUE-2" }, { mcpServers: mcp as never }, { deps });
      assert.equal(r.result.outcome, "ok");
      const a = argv(file);
      assert.equal(mcpArg(a, "viaproc"), undefined);
      assert.ok(mcpArg(a, "viareq"));
      const all = JSON.stringify([a, logs, r.evs]);
      // argv には値が出ない（子の env の BANTOU_CODEX_SECRET_n にだけ入る）。process.env の値はどこにも出ない
      assert.equal(all.includes("PROC-SECRET-VALUE-1"), false);
      assert.equal(all.includes("REQ-SECRET-VALUE-2"), false);
      const n = r.evs.filter((e) => e.kind === "notice" && (e as { code: string }).code === "mcp_skipped") as { text: string }[];
      assert.equal(n.length, 1);
      assert.match(n[0].text, /viaproc/);
      assert.doesNotMatch(n[0].text, /viareq/);
      assert.ok(logs.warn.some((m) => m.includes("viaproc")));
    } finally {
      delete process.env.PROC_ONLY_SECRET;
    }
  });

  it("[5] start before probe resolves the executable via deps.resolveExecutable", async () => {
    const asked: string[] = [];
    const { deps } = depsWithLogs({ resolveExecutable: async (n: string) => (asked.push(n), process.execPath) } as Partial<AgentDeps>);
    const r = await run({ FAKE_MODE: "ok" }, {}, { deps, fixed: false });
    assert.equal(r.result.outcome, "ok");
    assert.deepEqual(asked, ["codex"]);
  });
  it("[5] resolveExecutable null is executable_missing; abort while resolving never spawns", async () => {
    const { deps } = depsWithLogs({ resolveExecutable: async () => null } as Partial<AgentDeps>);
    assert.equal((await run({ FAKE_MODE: "ok" }, {}, { deps, fixed: false })).result.error?.code, "executable_missing");
    const pid = f("never.pid");
    const slow = depsWithLogs({ resolveExecutable: async () => (await new Promise((x) => setTimeout(x, 300)), process.execPath) } as Partial<AgentDeps>);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const r = await run({ FAKE_MODE: "ok", FAKE_PIDFILE: pid }, { hooks: { onSpawn: () => assert.fail("spawned") } }, { deps: slow.deps, fixed: false, signal: ac.signal });
    assert.equal(r.result.outcome, "cancelled");
    await new Promise((x) => setTimeout(x, 450));
    assert.equal(existsSync(pid), false);
  });

  it("[6] a page's rpc timeout in codexCatalogWithModelList is code timeout", async () => {
    const conn = { codexPath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env, FAKE_MODE: "ml-silent" } as NodeJS.ProcessEnv, rpcTimeoutMs: 300, closeGraceMs: 200 };
    const r = await codexCatalogWithModelList(conn, { fixed: catalog });
    assert.equal(r.extraError?.code, "timeout");
    assert.deepEqual(r.catalog, catalog);
  });

  it("[7] an unknown server request is refused with -32601 and the turn continues", async () => {
    const ans = f("unknown.json");
    const r = await run({ FAKE_MODE: "ask-unknown", FAKE_ANSWERFILE: ans });
    assert.equal(r.result.outcome, "ok");
    assert.equal(JSON.parse(readFileSync(ans, "utf8")).error.code, -32601);
  });

  it("[7] finish is guarded: abort + close + completion at once gives one run_end and one onExit (no contract wrapper)", async () => {
    const calls: string[] = [];
    const ac = new AbortController();
    const req = baseRequest(createCodexPlugin({ catalog }), { env: { ...(process.env as Record<string, string>), FAKE_MODE: "ok" }, modelValue: "m1", hooks: { onExit: () => calls.push("exit") } });
    const h = startCodexWorker(req, ac.signal, { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 });
    setTimeout(() => { ac.abort(); void h.close(); void h.close(); }, 40);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    await h.close();
    assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
    assert.equal(evs.at(-1)?.kind, "run_end");
    assert.equal(calls.length, 1);
  });

  it("[7] permission mode table reaches thread/start (all modes + unknown)", async () => {
    const want: Record<string, [string, string]> = {
      default: ["untrusted", "workspace-write"],
      acceptEdits: ["on-request", "workspace-write"],
      plan: ["on-request", "read-only"],
      bypassPermissions: ["never", "danger-full-access"],
      "no-such-mode": ["on-request", "workspace-write"],
    };
    for (const [mode, [ap, sb]] of Object.entries(want)) {
      const th = f(`perm-${mode}.json`);
      const r = await run({ FAKE_MODE: "ok", FAKE_THREADECHO: th }, { permissionPolicy: { mode } });
      assert.equal(r.result.outcome, "ok", mode);
      const p = JSON.parse(readFileSync(th, "utf8")).params;
      assert.equal(p.approvalPolicy, ap, mode);
      assert.equal(p.sandbox, sb, mode);
    }
  });

  it("[7] SIGKILL reaches a surviving member of the process group (leader exited, SIGTERM ignored)", async () => {
    const gc = f("orphan.gc");
    const r = await run({ FAKE_MODE: "orphan", FAKE_GCFILE: gc }, { closeGraceMs: 200 });
    assert.equal(r.result.outcome, "ok");
    await new Promise((x) => setTimeout(x, 150));
    assert.equal(alive(Number(readFileSync(gc, "utf8"))), false);
  });

  it("[8] logs, errors, events carry no secret / stderr body / prompt; stderr is length only; onRawLine is called", async () => {
    const { deps, logs } = depsWithLogs();
    const raw: string[] = [];
    const mcp = [
      { name: "h", type: "http", url: "http://h/", headers: { Authorization: "Bearer ${TOK_SECRET}", "X-K": "k-${KEY_SECRET}" } },
      { name: "s", command: "srv", env: { A: "a-${KEY_SECRET}", B: "LITERAL-SECRET-VALUE" } },
    ];
    const env = { FAKE_MODE: "ok", FAKE_TEXT: "AGENT-REPLY", FAKE_STDERR: "STDERR-BODY-SECRET-xyz", TOK_SECRET: "TOK-SECRET-VALUE", KEY_SECRET: "KEY-SECRET-VALUE" };
    const prompt = "PROMPT-BODY-qq";
    const ok = await run(env, { mcpServers: mcp as never, input: { text: prompt }, hooks: { onRawLine: (l) => raw.push(l) } }, { deps });
    const bad = await run({ ...env, FAKE_MODE: "bad-model" }, { mcpServers: mcp as never, input: { text: prompt } }, { deps });
    assert.equal(ok.result.outcome, "ok");
    assert.equal(bad.result.outcome, "error");
    const hay = JSON.stringify([logs, ok.evs, bad.evs, bad.result.error]);
    for (const s of ["TOK-SECRET-VALUE", "KEY-SECRET-VALUE", "LITERAL-SECRET-VALUE", "STDERR-BODY-SECRET-xyz", prompt]) assert.equal(hay.includes(s), false, s);
    // stderr は長さだけ
    assert.ok(logs.debug.some((m) => /stderr: \d+ bytes/.test(m)));
    // onRawLine: app-server の stdout の行が来る（Server が run の log の file に書く）。秘密は argv・env にだけ在り、行には出ない
    assert.ok(raw.length > 0);
    assert.ok(raw.some((l) => l.includes("AGENT-REPLY")));
    assert.equal(raw.some((l) => l.includes("SECRET")), false);
  });
});
