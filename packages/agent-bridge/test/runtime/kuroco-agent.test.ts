// Kuroco の Model → AgentHandle の共通変換（Issue #135・#85）。SDK は fake（実 API・credential は使わない）。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kurocoRunResult, startKurocoAgent, type KurocoResult, type KurocoSdkPort } from "../../src/runtime/kuroco-agent.ts";
import type { AgentHandle, RuntimeEvent, ToolApproval } from "../../src/runtime/index.ts";

const sdkOf = (model: unknown): KurocoSdkPort => ({ agents: { a: { defaultModel: "m", models: [{ key: "m", value: "v" }] } }, createAgent: async () => ({ m: () => model }) }) as unknown as KurocoSdkPort;
const approval = (async () => ({ decision: "allow" })) as unknown as ToolApproval;
const drain = async (h: AgentHandle): Promise<RuntimeEvent[]> => { const evs: RuntimeEvent[] = []; for await (const e of h.events) evs.push(e); return evs; };
const ends = (evs: RuntimeEvent[]) => evs.filter((e) => e.kind === "run_end");
const res = (r: Record<string, unknown>): KurocoResult => ({ kind: "result", sessionId: "s1", ...r }) as unknown as KurocoResult;

describe("kurocoRunResult", () => {
  it("success は ok で、finalText・structuredOutput・usage を写す", () => {
    assert.deepEqual(kurocoRunResult(res({ type: "success", finalText: "done", structuredOutput: { a: 1 }, usage: { contextTokens: 10, contextWindow: null } })), { outcome: "ok", finalText: "done", structuredOutput: { a: 1 }, usage: { contextTokens: 10, contextWindow: null } });
  });
  it("usage が両方 null の時は付けない", () => {
    assert.deepEqual(kurocoRunResult(res({ type: "success", usage: { contextTokens: null, contextWindow: null } })), { outcome: "ok" });
  });
  it("aborted は cancelled", () => {
    assert.equal(kurocoRunResult(res({ type: "aborted" })).outcome, "cancelled");
  });
  it("error は error。bridge に無い code は provider_error、在る code はそのまま", () => {
    assert.deepEqual(kurocoRunResult(res({ type: "error", error: { code: "x_unknown", message: "boom" } })).error, { code: "provider_error", message: "boom" });
    assert.deepEqual(kurocoRunResult(res({ type: "error", error: { code: "auth_missing", message: "no key" } })).error, { code: "auth_missing", message: "no key" });
  });
  it("timedOut=true は error / timed_out", () => {
    const r = kurocoRunResult(res({ type: "aborted", timedOut: true }));
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
});

describe("startKurocoAgent", () => {
  it("単発: prompt をそのまま query へ渡し、stream の終端で run_end を 1 回出す", async () => {
    let got: unknown;
    const model = { async *query(i: { prompt: unknown }) { got = i.prompt; yield res({ type: "success", finalText: "done" }); }, async abort() {} };
    const h = startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: { cwd: "/tmp" }, approval, mode: "worker", prompt: "hello" }, new AbortController().signal);
    const evs = await drain(h);
    assert.equal(got, "hello");
    assert.equal(ends(evs).length, 1);
    assert.equal(evs.at(-1)?.kind, "run_end");
    assert.deepEqual((evs.at(-1) as { result: unknown }).result, { outcome: "ok", finalText: "done", providerSessionId: "s1" });
    assert.equal((await h.send({ text: "more" })).accepted, false);
  });
  it("単発: result が来ないまま終わったら error", async () => {
    const model = { async *query() {}, async abort() {} };
    const evs = await drain(startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x" }, new AbortController().signal));
    assert.equal(ends(evs).length, 1);
    assert.equal((evs.at(-1) as { result: { outcome: string } }).result.outcome, "error");
  });
  it("timeoutMs: 時間で abort を呼び、run_end を error / timed_out で 1 回出す", async () => {
    let aborts = 0;
    let release = (): void => {};
    const model = { async *query() { await new Promise<void>((r) => { release = r; }); yield res({ type: "aborted" }); }, async abort() { aborts++; release(); } };
    const evs = await drain(startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x", timeoutMs: 30 }, new AbortController().signal));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(aborts, 1);
    assert.equal(ends(evs).length, 1);
    const r = (evs.at(-1) as { result: { outcome: string; timedOut?: boolean; error?: { code: string } } }).result;
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
  it("開いた入力: send した発言が届き、close で run_end を 1 回出す", async () => {
    const seen: unknown[] = [];
    const model = { async *query(i: { prompt: AsyncIterable<unknown> }) { for await (const p of i.prompt) { seen.push(p); yield res({ type: "success" }); } }, async abort() {} };
    const h = startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "interactive" }, new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) {
      evs.push(e);
      if (e.kind === "status" && e.state === "idle" && seen.length === 0) assert.deepEqual(await h.send({ text: "hi" }), { accepted: true, queued: false });
      if (e.kind === "turn_end") await h.close();
    }
    assert.deepEqual(seen, [{ text: "hi" }]);
    assert.equal(ends(evs).length, 1);
    assert.equal((evs.at(-1) as { result: { outcome: string } }).result.outcome, "ok");
  });
  it("配置されていない agent・食い違う model の指定は起動を断る", async () => {
    const model = { async *query() {}, async abort() {} };
    const a = await drain(startKurocoAgent({ agent: "none", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x" }, new AbortController().signal));
    assert.match((a.at(-1) as { result: { error: { message: string } } }).result.error.message, /配置されていない agent/);
    const b = await drain(startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x", modelValue: "other" }, new AbortController().signal));
    assert.match((b.at(-1) as { result: { error: { message: string } } }).result.error.message, /食い違う/);
  });
});
