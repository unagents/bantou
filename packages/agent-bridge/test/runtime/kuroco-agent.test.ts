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

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  type End = { result: { outcome: string; timedOut?: boolean; error?: { code: string; message: string } } };

  it("timeoutMs: model.abort の完了と query の終端を待ってから run_end を出す（時系列）", async () => {
    const log: string[] = [];
    let aborts = 0;
    let release = (): void => {};
    const model = {
      async *query() { await new Promise<void>((r) => { release = r; }); log.push("query:end"); yield res({ type: "aborted" }); },
      async abort() { aborts++; log.push("abort:start"); await sleep(80); release(); await sleep(20); log.push("abort:done"); },
    };
    const t0 = Date.now();
    const h = startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x", timeoutMs: 20 }, new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) { evs.push(e); if (e.kind === "run_end") log.push("run_end"); }
    const ms = Date.now() - t0;
    assert.deepEqual(log, ["abort:start", "query:end", "abort:done", "run_end"]);
    assert.ok(ms >= 100, `run_end は abort の完了の後（${ms}ms）`);
    assert.equal(aborts, 1);
    assert.equal(ends(evs).length, 1);
    const r = (evs.at(-1) as End).result;
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
  it("close: 同じ終了を待つ。重ねた close・後からの signal の abort でも、abort と run_end は 1 回", async () => {
    const log: string[] = [];
    let aborts = 0;
    let release = (): void => {};
    const model = {
      async *query() { await new Promise<void>((r) => { release = r; }); log.push("query:end"); yield res({ type: "aborted" }); },
      async abort() { aborts++; await sleep(50); log.push("abort:done"); release(); },
    };
    const ac = new AbortController();
    const h = startKurocoAgent({ agent: "a", sdk: sdkOf(model), options: {}, approval, mode: "worker", prompt: "x" }, ac.signal);
    const evsP = drain(h);
    await sleep(10);
    const c1 = h.close().then(() => { log.push("close1:done"); });
    const c2 = h.close().then(() => { log.push("close2:done"); });
    ac.abort();
    await Promise.all([c1, c2]);
    const evs = await evsP;
    assert.deepEqual(log, ["abort:done", "query:end", "close1:done", "close2:done"]);
    assert.equal(aborts, 1);
    assert.equal(ends(evs).length, 1);
    assert.equal((evs.at(-1) as End).result.outcome, "cancelled");
  });
  it("止める指示に応えない時: 猶予の後、終了を確認できない error で終わる（ok・cancelled にしない）", async () => {
    const hang = () => ({ async *query() { await new Promise<void>(() => {}); yield res({ type: "success" }); }, abort: () => new Promise<void>(() => {}) });
    const t0 = Date.now();
    const a = await drain(startKurocoAgent({ agent: "a", sdk: sdkOf(hang()), options: {}, approval, mode: "worker", prompt: "x", timeoutMs: 20 }, new AbortController().signal, { stopGraceMs: 40 }));
    const ms = Date.now() - t0;
    assert.ok(ms >= 55, `猶予を待つ（${ms}ms）`);
    assert.equal(ends(a).length, 1);
    const ra = (a.at(-1) as End).result;
    assert.equal(ra.outcome, "error");
    assert.equal(ra.timedOut, true);
    assert.equal(ra.error?.code, "timed_out");
    assert.match(ra.error?.message ?? "", /終了を確認できない/);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const b = await drain(startKurocoAgent({ agent: "a", sdk: sdkOf(hang()), options: {}, approval, mode: "worker", prompt: "x" }, ac.signal, { stopGraceMs: 40 }));
    assert.equal(ends(b).length, 1);
    const rb = (b.at(-1) as End).result;
    assert.equal(rb.outcome, "error");
    assert.equal(rb.error?.code, "provider_error");
    assert.match(rb.error?.message ?? "", /終了を確認できない/);
  });
  it("createAgent の途中で時間切れ: query を始めず、createAgent の後に timed_out で 1 回終わる", async () => {
    let queried = false;
    let aborts = 0;
    let created = 0;
    const model = { async *query() { queried = true; yield res({ type: "success" }); }, async abort() { aborts++; } };
    const sdk = { agents: { a: { defaultModel: "m", models: [{ key: "m", value: "v" }] } }, createAgent: async () => { await sleep(70); created = Date.now(); return { m: () => model }; } } as unknown as KurocoSdkPort;
    const evs = await drain(startKurocoAgent({ agent: "a", sdk, options: {}, approval, mode: "worker", prompt: "x", timeoutMs: 20 }, new AbortController().signal));
    const t1 = Date.now();
    await sleep(30);
    assert.equal(queried, false);
    assert.equal(aborts, 0);
    assert.ok(created > 0 && t1 >= created, "run_end は createAgent の後");
    assert.equal(ends(evs).length, 1);
    const r = (evs.at(-1) as End).result;
    assert.equal(r.outcome, "error");
    assert.equal(r.error?.code, "timed_out");
  });
});
