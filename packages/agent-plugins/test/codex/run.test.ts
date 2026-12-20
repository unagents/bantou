import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { createRegistry, type RunEnd, type RunRequest, type RuntimeEvent } from "@agent-hand/bantou-agent-runtime";
import { baseRequest, runContractSuite } from "@agent-hand/bantou-agent-runtime/testing";
import { dummyCli, testDeps } from "@agent-hand/bantou-agent-runtime/testing";
import { createCodexPlugin, withCodexModelList } from "../../src/codex/index.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] };
const plugin = () => createCodexPlugin({ catalog, codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 });
const tmp = mkdtempSync(join(tmpdir(), "codex-run-"));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function run(env: Record<string, string>, over: Partial<RunRequest> = {}, signal = new AbortController().signal) {
  const p = plugin();
  const a = createRegistry([p]).create("codex", testDeps());
  const calls: string[] = [];
  const h = a.start(
    baseRequest(p, { env: { ...(process.env as Record<string, string>), ...env }, modelValue: "m1", hooks: { onSpawn: () => calls.push("spawn"), onExit: () => calls.push("exit") }, ...over }),
    signal,
  );
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) { evs.push(e); if (e.kind === "run_end") calls.push("end"); }
  await h.close();
  const end = evs.filter((e): e is RunEnd => e.kind === "run_end");
  assert.equal(end.length, 1);
  assert.equal(evs.at(-1)?.kind, "run_end");
  return { evs, result: end[0].result, calls };
}
const f = (n: string) => join(tmp, n);

describe("codex worker run", () => {
  it("new thread: ok, finalText, providerSessionId, hooks order", async () => {
    const r = await run({ FAKE_MODE: "ok", FAKE_TEXT: "hello" });
    assert.equal(r.result.outcome, "ok");
    assert.equal(r.result.finalText, "hello");
    assert.equal(r.result.providerSessionId, "th-1");
    assert.deepEqual(r.calls, ["spawn", "exit", "end"]);
  });
  it("resume keeps the thread id", async () => {
    const r = await run({ FAKE_MODE: "ok" }, { resumeRef: "th-9" });
    assert.equal(r.result.providerSessionId, "th-9");
  });
  it("resume of a missing thread is session_missing", async () => {
    const r = await run({ FAKE_MODE: "no-thread" }, { resumeRef: "th-x" });
    assert.equal(r.result.error?.code, "session_missing");
  });
  it("passes outputSchema, model and input to turn/start; structuredOutput parsed", async () => {
    const schema = { type: "object", properties: { a: { type: "number" } }, required: ["a"] };
    const echo = f("echo.json");
    const r = await run({ FAKE_MODE: "ok", FAKE_TEXT: '{"a":1}', FAKE_ECHO: echo }, { outputSchema: schema, input: { text: "go" } });
    assert.deepEqual(r.result.structuredOutput, { a: 1 });
    const p = JSON.parse(readFileSync(echo, "utf8"));
    assert.deepEqual(p.outputSchema, schema);
    assert.equal(p.model, "m1");
    assert.equal(p.input[0].text, "go");
  });
  it("no schema: no structuredOutput and no outputSchema sent", async () => {
    const echo = f("echo2.json");
    const r = await run({ FAKE_MODE: "ok", FAKE_TEXT: '{"a":1}', FAKE_ECHO: echo });
    assert.equal(r.result.structuredOutput, undefined);
    assert.equal("outputSchema" in JSON.parse(readFileSync(echo, "utf8")), false);
  });
  it("non-JSON result with schema is output_invalid (no scraping)", async () => {
    const r = await run({ FAKE_MODE: "ok", FAKE_TEXT: 'here: {"a":1} ok' }, { outputSchema: { type: "object" } });
    assert.equal(r.result.error?.code, "output_invalid");
  });
  it("schema mismatch is output_invalid (wrapper)", async () => {
    const r = await run({ FAKE_MODE: "ok", FAKE_TEXT: '{"a":"x"}' }, { outputSchema: { type: "object", properties: { a: { type: "number" } } } });
    assert.equal(r.result.error?.code, "output_invalid");
  });
  for (const [mode, expect] of [
    ["ask-cmd", { decision: "decline" }],
    ["ask-file", { decision: "decline" }],
    ["ask-perm", { permissions: {}, scope: "turn" }],
    ["ask-q", { answers: {} }],
    ["ask-legacy", { decision: "denied" }],
    ["ask-elic", { action: "decline", content: null }],
  ] as const) {
    it(`declines ${mode} and continues the turn`, async () => {
      const ans = f(`${mode}.json`);
      const r = await run({ FAKE_MODE: mode, FAKE_ANSWERFILE: ans });
      assert.equal(r.result.outcome, "ok");
      assert.deepEqual(JSON.parse(readFileSync(ans, "utf8")).result, expect);
    });
  }
  it("declined and turn failed is permission_denied", async () => {
    const r = await run({ FAKE_MODE: "ask-cmd-deny", FAKE_ANSWERFILE: f("d.json") });
    assert.equal(r.result.error?.code, "permission_denied");
  });
  it("auth missing at thread/start, turn/start and turn failure is auth_missing", async () => {
    for (const mode of ["auth-thread", "auth-turn", "auth-fail"]) assert.equal((await run({ FAKE_MODE: mode })).result.error?.code, "auth_missing", mode);
  });
  it("model rejected is provider_error", async () => {
    assert.equal((await run({ FAKE_MODE: "bad-model" })).result.error?.code, "provider_error");
  });
  it("turn failure is provider_error with message", async () => {
    const r = await run({ FAKE_MODE: "fail" });
    assert.equal(r.result.error?.code, "provider_error");
    assert.match(r.result.error!.message, /boom/);
  });
  it("abort cancels once and leaves no process", async () => {
    const pid = f("abort.pid");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const r = await run({ FAKE_MODE: "hang", FAKE_PIDFILE: pid }, {}, ac.signal);
    assert.equal(r.result.outcome, "cancelled");
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(alive(Number(readFileSync(pid, "utf8"))), false);
  });
  it("timeout is timed_out and kills child and grandchild", async () => {
    const pid = f("to.pid"), gc = f("to.gc");
    const r = await run({ FAKE_MODE: "grandchild", FAKE_PIDFILE: pid, FAKE_GCFILE: gc }, { timeoutMs: 600, closeGraceMs: 200 });
    assert.equal(r.result.error?.code, "timed_out");
    assert.equal(r.result.timedOut, true);
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(alive(Number(readFileSync(pid, "utf8"))), false);
    assert.equal(alive(Number(readFileSync(gc, "utf8"))), false);
  });
  it("crash mid-turn is crashed", async () => {
    assert.equal((await run({ FAKE_MODE: "crash" })).result.error?.code, "crashed");
  });
  it("no response to initialize is provider_error and the child is stopped", async () => {
    const pid = f("ni.pid");
    const r = await run({ FAKE_MODE: "no-init", FAKE_PIDFILE: pid });
    assert.equal(r.result.error?.code, "provider_error");
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(alive(Number(readFileSync(pid, "utf8"))), false);
  });
  it("no response to turn/start is provider_error", async () => {
    assert.equal((await run({ FAKE_MODE: "silent-turn" })).result.error?.code, "provider_error");
  });
  it("exit right after turn/completed still ends ok exactly once", async () => {
    const r = await run({ FAKE_MODE: "exit-race", FAKE_TEXT: "raced" });
    assert.equal(r.result.outcome, "ok");
    assert.equal(r.result.finalText, "raced");
  });
  it("missing executable is executable_missing", async () => {
    const p = createCodexPlugin({ catalog, codexPath: join(tmp, "nope") });
    const a = createRegistry([p]).create("codex", testDeps());
    const h = a.start(baseRequest(p, { modelValue: "m1" }), new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    assert.equal((evs.at(-1) as RunEnd).result.error?.code, "executable_missing");
  });
  it("interactive is unsupported_mode for now", () => {
    const p = plugin();
    const a = createRegistry([p]).create("codex", testDeps());
    assert.throws(() => a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal), { code: "unsupported_mode" });
  });
  it("probe: ok with fixed path, executable_missing from resolver, unsupported_platform", async () => {
    const a = createRegistry([plugin()]).create("codex", testDeps());
    assert.equal((await a.probe({ platform: "linux", env: {} })).available, true);
    assert.equal((await a.probe({ platform: "win32", env: {} })).available, false);
    const p2 = createCodexPlugin({ catalog, resolve: async () => ({ ok: false, reason: "codex が見つからない" }) });
    const r = await createRegistry([p2]).create("codex", testDeps()).probe({ platform: "linux", env: {} });
    assert.deepEqual(r, { available: false, code: "executable_missing", reason: "codex が見つからない" });
    const p3 = createCodexPlugin({ catalog, resolve: async () => ({ ok: true, path: "/x", source: "PATH", version: "0.174.0" }) });
    assert.deepEqual(await createRegistry([p3]).create("codex", testDeps()).probe({ platform: "linux", env: {} }), { available: true, version: "0.174.0" });
  });
});

describe("codex model/list", () => {
  const conn = (mode: string) => ({ codexPath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env, FAKE_MODE: mode } as NodeJS.ProcessEnv, rpcTimeoutMs: 800, closeGraceMs: 200 });
  const pagesOf = (call: (p: any) => Promise<any>) => async () => {
    const pages = [];
    let cursor: string | undefined;
    do { const pg = await call({ cursor, includeHidden: true }); pages.push(pg); cursor = typeof pg.nextCursor === "string" ? pg.nextCursor : undefined; } while (cursor);
    return pages;
  };
  it("2 pages incl. hidden row come back via call", async () => {
    const r = await withCodexModelList(conn("ok"), (call) => pagesOf(call)());
    assert.ok(r.ok);
    assert.equal(r.value.length, 2);
    assert.equal((r.value[0].data as any[]).length, 2);
  });
  it("method not found surfaces code -32601 to the caller, no throw", async () => {
    const r = await withCodexModelList(conn("no-method"), async (call) => call({}).catch((e) => e.code));
    assert.ok(r.ok);
    assert.equal(r.value, -32601);
  });
  it("timeout is reported as timedOut error, not thrown", async () => {
    const r = await withCodexModelList(conn("ml-silent"), async (call) => call({}).catch((e) => e.timedOut));
    assert.ok(r.ok);
    assert.equal(r.value, true);
  });
  it("initialize failure returns a reason", async () => {
    const r = await withCodexModelList(conn("no-init"), async () => 1);
    assert.equal(r.ok, false);
  });
  it("missing executable returns a reason without throwing", async () => {
    const r = await withCodexModelList({ ...conn("ok"), codexPath: join(tmp, "nope"), prefixArgs: [] }, async () => 1);
    assert.equal(r.ok, false);
  });
  it("child is stopped after use", async () => {
    const pid = f("ml.pid");
    await withCodexModelList({ ...conn("ok"), env: { ...conn("ok").env, FAKE_PIDFILE: pid } }, async (call) => call({}));
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(alive(Number(readFileSync(pid, "utf8"))), false);
  });
});

// interactive は次の回（./interactive）。それまで契約 test の対話の項目は、ダミーの instance に回して通す（worker の項目は codex 自身）。
runContractSuite("codex (fake app-server; interactive delegated to a dummy until ./interactive exists)", () => {
  const real = plugin();
  const dummy = dummyCli();
  return {
    manifest: real.manifest,
    create: (deps) => {
      const r = real.create(deps), d = dummy.create(deps);
      return { probe: (h) => r.probe(h), start: (req, sig) => (req.mode === "interactive" ? d.start(req, sig) : r.start(req, sig)) };
    },
  };
});

process.on("exit", () => { if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }); });
