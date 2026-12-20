import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentDeps, type AgentHandle, type RunRequest } from "@agent-hand/bantou-agent-runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-runtime/events";
import { runContractSuite } from "@agent-hand/bantou-agent-runtime/testing";
import { testDeps } from "@agent-hand/bantou-agent-runtime/testing";
import { createJaiPlugin, loadJaiCatalog } from "../../src/jai/plugin.ts";
import { jaiSchemaInstruction } from "../../src/jai/run.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m" }] };
const mk = (mode = "normal", over: Partial<AgentDeps> = {}) => {
  const plugin = createJaiPlugin({
    sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null },
    launch: { command: process.execPath, args: [fixture], env: { ...process.env, FAKE_MODE: mode } },
    catalog,
    run: { readyTimeoutMs: 5000 },
  });
  const inst = createRegistry([plugin]).create("jai", { ...testDeps(), ...over });
  return { plugin, inst };
};
const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  mode: "worker", cwd: process.cwd(), profileRef: "p", modelValue: "m", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, closeGraceMs: 500, ...over,
});
async function all(h: AgentHandle): Promise<RuntimeEvent[]> { const o: RuntimeEvent[] = []; for await (const e of h.events) o.push(e); return o; }
const end = (evs: RuntimeEvent[]) => evs.at(-1) as RunEnd;
const nextWhere = async (it: AsyncIterator<RuntimeEvent>, f: (e: RuntimeEvent) => boolean) => { for (;;) { const r = await it.next(); if (r.done) throw new Error("ended"); if (f(r.value)) return r.value; } };
const sig = () => new AbortController().signal;

runContractSuite("jai (fake child)", () => mk("contract").plugin);

describe("jai plugin", () => {
  test("worker: 終端 1 回・finalText・providerSessionId・孤児なし", async () => {
    const { inst } = mk();
    let pid = 0;
    const evs = await all(inst.start(req({ hooks: { onSpawn: (p) => { pid = p.pid; } } }), sig()));
    assert.equal(end(evs).result.outcome, "ok");
    assert.equal(end(evs).result.finalText, "echo hi");
    assert.equal(end(evs).result.providerSessionId, "jc-1");
    await new Promise((r) => setTimeout(r, 300));
    assert.throws(() => process.kill(pid, 0), "実行子が残っていない");
  });
  test("worker: 許可の問いは断る（host に届かない）", async () => {
    let reached = 0;
    const { inst } = mk("normal", { approval: async () => { reached++; return { decision: "allow" }; } });
    const evs = await all(inst.start(req({ input: { text: "ask" } }), sig()));
    assert.equal(reached, 0);
    assert.equal(end(evs).result.finalText, "denied worker run: approval is not available");
  });
  test("interactive: 続き・割り込み・許可の allow / deny", async () => {
    for (const [decision, text] of [["allow", "allowed"], ["deny", "denied no"]] as const) {
      const { inst } = mk("normal", { approval: async () => ({ decision, reason: "no" }) });
      const h = inst.start(req({ mode: "interactive", input: { text: "ask" } }), sig());
      const it = h.events[Symbol.asyncIterator]();
      const b = await nextWhere(it, (e) => e.kind === "assistant_block" && e.text === text);
      assert.ok(b);
      await h.close();
    }
  });
  test("interactive: 許可の取り消し（interrupt）", async () => {
    let aborted = false;
    const { inst } = mk("normal", { approval: (r) => new Promise((res) => { r.signal.addEventListener("abort", () => { aborted = true; res({ decision: "deny" }); }); }) });
    const h = inst.start(req({ mode: "interactive", input: { text: "ask" } }), sig());
    const it = h.events[Symbol.asyncIterator]();
    await nextWhere(it, (e) => e.kind === "tool_call");
    await h.interrupt();
    await nextWhere(it, (e) => e.kind === "turn_end");
    assert.equal(aborted, true);
    await h.close();
  });
  test("interactive: resume は保存済みの sessionId、project を足さない", async () => {
    const { inst } = mk();
    const h = inst.start(req({ mode: "interactive", resumeRef: "saved-1", input: { text: "params" } }), sig());
    const it = h.events[Symbol.asyncIterator]();
    const b = (await nextWhere(it, (e) => e.kind === "assistant_block")) as { text: string };
    const p = JSON.parse(b.text);
    assert.equal(p.resume, "saved-1");
    assert.equal(p.project, null);
    await h.close();
  });
  test("interactive: setModel と interrupt、close は 1 回の cancelled", async () => {
    const { inst } = mk();
    const h = inst.start(req({ mode: "interactive" }), sig());
    const it = h.events[Symbol.asyncIterator]();
    await nextWhere(it, (e) => e.kind === "turn_end");
    await h.setModel("m2");
    await h.close();
    const e = await nextWhere(it, (x) => x.kind === "run_end");
    assert.equal((e as RunEnd).result.outcome, "cancelled");
  });
  test("断片の think tag は両 mode で 1 回だけ分けられる", async () => {
    for (const mode of ["worker", "interactive"] as const) {
      const { inst } = mk();
      const h = inst.start(req({ mode, input: { text: "think-frag" } }), sig());
      const seen: RuntimeEvent[] = [];
      for await (const e of h.events) { seen.push(e); if (e.kind === "turn_end") break; }
      await h.close();
      const blocks = seen.filter((e) => e.kind === "assistant_block") as { block: string; text: string }[];
      assert.deepEqual(blocks.map((b) => [b.block, b.text]), [["thinking", "reason"], ["text", "answer"]]);
    }
  });
  test("error の対応: 認証 / session / 403 / crash / 時間切れ", async () => {
    const cases: [string, string, Partial<RunRequest>, string][] = [
      ["auth", "hi", {}, "auth_missing"],
      ["resume-fail", "hi", { resumeRef: "gone" }, "session_missing"],
      ["normal", "forbidden", {}, "provider_error"],
      ["normal", "expire", {}, "auth_missing"],
      ["normal", "die", {}, "crashed"],
      ["normal", "hold", { timeoutMs: 300 }, "timed_out"],
    ];
    for (const [mode, text, over, code] of cases) {
      const { inst } = mk(mode);
      const r = end(await all(inst.start(req({ input: { text }, ...over }), sig()))).result;
      assert.equal(r.outcome, "error", `${mode}/${text}`);
      assert.equal(r.error?.code, code, `${mode}/${text}: ${r.error?.message}`);
    }
    // 403 の文はそのまま載る
    const { inst } = mk();
    const r = end(await all(inst.start(req({ input: { text: "forbidden" } }), sig()))).result;
    assert.match(r.error!.message, /403 Forbidden/);
  });
  test("crash の隔離: 親は生きていて次の run が動く", async () => {
    const { inst } = mk();
    assert.equal(end(await all(inst.start(req({ input: { text: "die" } }), sig()))).result.error?.code, "crashed");
    assert.equal(end(await all(inst.start(req(), sig()))).result.outcome, "ok");
  });
  test("outputSchema: JSON を読む / JSON でなければ output_invalid", async () => {
    const outputSchema = { type: "object", required: ["a"], properties: { a: { type: "number" } } };
    const { inst } = mk();
    const ok = end(await all(inst.start(req({ outputSchema, input: { text: 'say:{"a":1}' } }), sig()))).result;
    assert.deepEqual(ok.structuredOutput, { a: 1 });
    const ng = end(await all(inst.start(req({ outputSchema, input: { text: "say:前置き {\"a\":1}" } }), sig()))).result;
    assert.equal(ng.error?.code, "output_invalid");
    assert.match(jaiSchemaInstruction(outputSchema), /JSON schema/);
  });
  test("probe: SDK が無い・catalog が null は使えない理由を返す", async () => {
    const { inst } = mk();
    const r = await inst.probe({ platform: process.platform, env: {} });
    assert.equal(r.available, false);
    assert.equal(loadJaiCatalog("/none", () => null), null);
    assert.equal(loadJaiCatalog("/x", () => "{bad"), null);
    assert.ok(loadJaiCatalog("/x", () => JSON.stringify(catalog)));
  });
});
