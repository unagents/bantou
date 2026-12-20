// 1 つの plugin としての性質（契約の最終・catalog・resolveExecutable）。偽の app-server。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentPlugin, type RunEnd, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { baseRequest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { codexCatalog, codexCatalogWithModelList, createCodexPlugin, WORKER_DEFAULT_TIMEOUT_MS } from "../../../src/plugins/codex/index.ts";

const W = fileURLToPath(new URL("./fixtures/fake-codex-worker.mjs", import.meta.url));
const I = fileURLToPath(new URL("./fixtures/fake-interactive-app-server.mjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "codex-plugin-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const mk = (script: string) => createCodexPlugin({ codexPath: process.execPath, prefixArgs: [script], rpcTimeoutMs: 1500 });
async function end(h: { events: AsyncIterable<RuntimeEvent> }) {
  let e: RuntimeEvent | undefined;
  for await (e of h.events) { /* drain */ }
  return (e as RunEnd).result;
}

describe("codex plugin", () => {
  it("catalog: fixed codexCatalog by default, null is allowed", () => {
    assert.equal(createCodexPlugin().manifest.catalog, codexCatalog);
    assert.equal(createCodexPlugin({ catalog: null }).manifest.catalog, null);
  });
  it("worker timeout default is 60 minutes", () => assert.equal(WORKER_DEFAULT_TIMEOUT_MS, 3_600_000));
  it("outputSchema: ok carries structuredOutput; non-JSON is output_invalid and keeps finalText", async () => {
    const p = mk(W);
    const a = createRegistry([p]).create("codex", testDeps());
    const env = { ...(process.env as Record<string, string>) };
    const ok = await end(a.start(baseRequest(p, { env: { ...env, FAKE_TEXT: '{"a":1}' }, outputSchema: { type: "object" } }), new AbortController().signal));
    assert.equal(ok.outcome, "ok");
    assert.deepEqual(ok.structuredOutput, { a: 1 });
    const bad = await end(a.start(baseRequest(p, { env: { ...env, FAKE_TEXT: "not json" }, outputSchema: { type: "object" } }), new AbortController().signal));
    assert.equal(bad.outcome, "error");
    assert.equal(bad.error?.code, "output_invalid");
    assert.equal(bad.finalText, "not json");
  });
  it("instructions go to -c developer_instructions (interactive spawn args)", async () => {
    const log = join(tmp, "argv.jsonl");
    const p = mk(I);
    const a = createRegistry([p]).create("codex", testDeps());
    const h = a.start(baseRequest(p, { mode: "interactive", env: { ...(process.env as Record<string, string>), FAKE_LOG: log }, instructions: "be brief" }), new AbortController().signal);
    for (let i = 0; i < 100 && !(existsSync(log) && readFileSync(log, "utf8").includes("turn/start")); i++) await new Promise((r) => setTimeout(r, 20));
    await h.close();
    assert.ok(readFileSync(log, "utf8").includes("developer_instructions=\\\"be brief\\\""));
  });
  it("permission question carries the run's mode and reaches the host only for interactive", async () => {
    const p = mk(I);
    const deps = testDeps();
    const seen: string[] = [];
    deps.approval = async (r) => { seen.push(r.mode); return { decision: "allow" }; };
    const a = createRegistry([p]).create("codex", deps);
    const ac = new AbortController();
    const h = a.start(baseRequest(p, { mode: "interactive", env: process.env as Record<string, string> }), ac.signal);
    await h.send({ text: "ASK" });
    for (let i = 0; i < 100 && !seen.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, ["interactive"]);
    await h.close();
  });
  it("probe uses deps.resolveExecutable when given (null = executable_missing)", async () => {
    const p = createCodexPlugin();
    const d1 = testDeps(); d1.resolveExecutable = async () => null;
    assert.deepEqual(await createRegistry([p]).create("codex", d1).probe({ platform: "linux", env: {} }), { available: false, code: "executable_missing", reason: "codex が見つからない" });
    const d2 = testDeps(); d2.resolveExecutable = async (n) => `/x/${n}`;
    assert.deepEqual(await createRegistry([p]).create("codex", d2).probe({ platform: "linux", env: {} }), { available: true });
  });
  it("codexCatalogWithModelList: adds listed models; any failure keeps the fixed catalog", async () => {
    const conn = (mode: string, path = process.execPath) => ({ codexPath: path, prefixArgs: [W], cwd: process.cwd(), env: { ...process.env, FAKE_MODE: mode } as NodeJS.ProcessEnv, rpcTimeoutMs: 800, closeGraceMs: 200 });
    const ok = await codexCatalogWithModelList(conn("ok"));
    assert.equal(ok.extraError, undefined);
    assert.deepEqual(ok.catalog.models.slice(codexCatalog.models.length).map((m) => m.id), ["a", "b"]);
    for (const [mode, path] of [["no-method", process.execPath], ["ml-silent", process.execPath], ["ok", join(tmp, "nope")]] as const) {
      const r = await codexCatalogWithModelList(conn(mode, path), { timeoutMs: 500 });
      assert.equal(r.catalog.models.length, codexCatalog.models.length);
      assert.ok(r.extraError);
    }
  });
  it("probe の catalog: modelList を選んだ時だけ実行時の一覧を返す。失敗しても probe は使え、固定の一覧のまま", async () => {
    const mk = (modelList?: boolean) => createCodexPlugin({ codexPath: process.execPath, prefixArgs: [W], rpcTimeoutMs: 800, ...(modelList ? { modelList } : {}), resolve: undefined });
    const probe = (p: AgentPlugin, mode: string) => createRegistry([p]).create("codex", testDeps()).probe({ platform: "linux", env: { ...process.env, FAKE_MODE: mode } as Record<string, string> });
    const off = await probe(mk(), "ok");
    assert.deepEqual(off, { available: true });
    const on = (await probe(mk(true), "ok")) as { available: true; catalog?: { models: Array<{ id: string }> } };
    assert.equal(on.available, true);
    assert.deepEqual(on.catalog!.models.slice(codexCatalog.models.length).map((m) => m.id), ["a", "b"]);
    const bad = (await probe(mk(true), "no-method")) as { available: true; catalog?: { models: unknown[] } };
    assert.equal(bad.available, true);
    assert.equal(bad.catalog!.models.length, codexCatalog.models.length);
  });
});
