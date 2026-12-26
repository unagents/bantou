// Kuroco の Model → AgentHandle の共通変換を、実 SDK（@kuroco/runtime の試験用の隔離 instance）と合成の配布物で確かめる（Issue #135）。
// 取得は手元の自己署名 HTTPS だけ。実 API・credential は使わない。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { KUROCO_CLOSE_GRACE_MS, KUROCO_CLOSE_TIMEOUT_MS, KUROCO_STOP_UNCONFIRMED, startKurocoAgent, type KurocoAgentStart, type KurocoSdkPort } from "../../src/runtime/kuroco-agent.ts";
import { guardHandle, type AgentHandle, type RunResult, type RuntimeEvent, type ToolApproval } from "../../src/runtime/index.ts";

const AGENT = "agent-fx";
const ROOT = mkdtempSync(join(process.cwd(), ".tmp-kuroco-real-sdk-"));

// 配布物の入口。配置先に node_modules は無いので、contract は同梱した dist を相対 path で読む。
const ENTRY = `import { defineModel } from './vendor/contract/dist/src/index.js';
export const ok = defineModel((options) => ({
  async query(input, ctx) {
    await ctx.messages('s-ok').result({ type: 'success', finalText: 'got:' + input.prompt, structuredOutput: { cwd: options.cwd, canUseTool: typeof options.canUseTool }, usage: { contextTokens: 10, contextWindow: null } });
  },
  async abort() {},
}));
export const none = defineModel(() => ({ async query() {}, async abort() {} }));
export const err = defineModel(() => ({
  async query(_i, ctx) { await ctx.messages('s-err').result({ type: 'error', error: { code: 'auth_missing', message: 'no key' } }); },
  async abort() {},
}));
export const late = defineModel(() => ({
  async query(_i, ctx) { await ctx.messages('s-late').result({ type: 'error', timedOut: true, reason: 'too slow' }); },
  async abort() {},
}));
export const hang = defineModel(() => {
  let stop = null;
  let aborted = false;
  return {
    async query(_i, ctx) {
      const w = ctx.messages('s-hang');
      await w.status({ state: 'running' });
      if (!aborted) await new Promise((r) => { stop = r; });
      await w.result({ type: 'aborted' });
    },
    async abort() { aborted = true; stop?.(); },
  };
});
export const slow = defineModel(() => {
  let stop = null;
  let aborted = false;
  const log = (s) => globalThis.__kurocoRealSdkLog?.push(s);
  return {
    async query(_i, ctx) {
      const w = ctx.messages('s-slow');
      await w.status({ state: 'running' });
      if (!aborted) await new Promise((r) => { stop = r; });
      log('query:end');
      await w.result({ type: 'aborted' });
    },
    async abort() {
      log('abort:start');
      await new Promise((r) => setTimeout(r, 80));
      aborted = true;
      stop?.();
      await new Promise((r) => setTimeout(r, 20));
      log('abort:done');
    },
  };
});
export const multi = defineModel(() => {
  let stop = null;
  let aborted = false;
  const log = (s) => globalThis.__kurocoRealSdkLog?.push(s);
  return {
    async query(input, ctx) {
      log('query:start');
      const w = ctx.messages('s-multi');
      let n = 0;
      for await (const p of input.prompt) {
        n++;
        log('input:' + p.text);
        if (String(p.text).startsWith('hang')) {
          await w.status({ state: 'running' });
          if (!aborted) await new Promise((r) => { stop = r; });
          stop = null;
          aborted = false;
          await w.result({ type: 'aborted' });
          continue;
        }
        await w.result({ type: 'success', finalText: 'turn' + n + ':' + p.text, usage: { contextTokens: n, contextWindow: null } });
      }
      log('query:end');
    },
    async abort() { log('abort'); aborted = true; stop?.(); },
  };
});
export const stuck = defineModel(() => ({
  async query(_i, ctx) {
    await ctx.messages('s-stuck').status({ state: 'running' });
    await new Promise(() => {});
  },
  abort() {
    globalThis.__kurocoRealSdkLog?.push('abort:start');
    return new Promise(() => {});
  },
}));
`;
const KEYS = ["ok", "none", "err", "late", "hang", "slow", "multi", "stuck"];
/** 配布物（同じ process で動く）が書く時系列の記録。 */
const G = globalThis as { __kurocoRealSdkLog?: string[] };

let server: Server;
let sdk: KurocoSdkPort;

before(async () => {
  // 配布物: manifest.json・入口・contract の dist
  const pack = join(ROOT, "pack");
  mkdirSync(pack);
  const contract = dirname(dirname(dirname(fileURLToPath(import.meta.resolve("@kuroco/contract")))));
  mkdirSync(join(pack, "vendor", "contract", "dist"), { recursive: true });
  cpSync(join(contract, "dist", "src"), join(pack, "vendor", "contract", "dist", "src"), { recursive: true, dereference: true });
  cpSync(join(contract, "package.json"), join(pack, "vendor", "contract", "package.json"), { dereference: true });
  writeFileSync(join(pack, "agent.mjs"), ENTRY);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({ version: "1.0.0", agents: { [AGENT]: { entry: "./agent.mjs", models: KEYS.map((key) => ({ key, value: `v_${key}` })), defaultModel: "ok" } } }));
  const archive = join(ROOT, "agent-fx.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", pack, "manifest.json", "agent.mjs", "vendor"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "ignore" });
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const key = join(ROOT, "key.pem"), crt = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  const ca = readFileSync(crt, "utf8");
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    if (req.url === "/agent-fx.tar.gz") { res.writeHead(200); res.end(bytes); } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/agent-fx.tar.gz`;

  // 試験用の隔離 instance は公開入口（index）に無いので、同じ package の sdk.js を path で読む
  const mod = await import("../../node_modules/@kuroco/runtime/dist/src/sdk.js");
  const iso = mod.createIsolatedSdkForTest();
  iso.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }) });
  const base = join(ROOT, "base");
  mkdirSync(base);
  iso.sdk.configure(base);
  await iso.sdk.loadAgent(url, { sha256 });
  sdk = iso.sdk as KurocoSdkPort;
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const approval = (async () => ({ decision: "allow" })) as unknown as ToolApproval;
type OnEvent = (e: RuntimeEvent, h: AgentHandle, ac: AbortController) => void | Promise<void>;
async function run(modelKey: string, extra: Partial<KurocoAgentStart> = {}, onEvent?: OnEvent, test?: { stopGraceMs?: number }): Promise<RuntimeEvent[]> {
  const ac = new AbortController();
  const h = startKurocoAgent({ agent: AGENT, modelKey, sdk, options: { cwd: ROOT }, approval, mode: "worker", prompt: "hello", ...extra }, ac.signal, test);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) { evs.push(e); await onEvent?.(e, h, ac); }
  return evs;
}
/** run_end は 1 回で、列の最後。 */
const endOf = (evs: RuntimeEvent[]): RunResult => {
  assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
  assert.equal(evs.at(-1)?.kind, "run_end");
  return (evs.at(-1) as { result: RunResult }).result;
};
const isRunning = (e: RuntimeEvent): boolean => e.kind === "status" && (e as { state?: string }).state === "running";

describe("startKurocoAgent（実 SDK・合成の配布物）", () => {
  it("loadAgent の後、台帳に agent と model の key が載る", () => {
    assert.deepEqual(sdk.agents[AGENT]?.models.map((m) => m.key), KEYS);
    assert.equal(sdk.agents[AGENT]?.defaultModel, "ok");
  });
  it("単発の result: prompt と Options が plugin へ届き、finalText・structuredOutput・usage を写す", async () => {
    const r = endOf(await run("ok"));
    assert.equal(r.outcome, "ok");
    assert.equal(r.finalText, "got:hello");
    assert.deepEqual(r.structuredOutput, { cwd: ROOT, canUseTool: "function" });
    assert.deepEqual(r.usage, { contextTokens: 10, contextWindow: null });
    assert.equal(r.providerSessionId, "s-ok");
  });
  it("no-result: 結果が来ないまま終端したら error / provider_error", async (t) => {
    const r = endOf(await run("none"));
    assert.equal(r.outcome, "error");
    assert.equal(r.error?.code, "provider_error");
    t.diagnostic(`no-result の message: ${r.error?.message}`);
  });
  it("error: code と message を写す", async () => {
    const r = endOf(await run("err"));
    assert.equal(r.outcome, "error");
    assert.deepEqual(r.error, { code: "auth_missing", message: "no key" });
  });
  it("timedOut=true の result は error / timed_out", async () => {
    const r = endOf(await run("late"));
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
  it("timeoutMs を過ぎたら abort し、error / timed_out で 1 回終わる", async () => {
    const r = endOf(await run("hang", { timeoutMs: 200 }));
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
  it("signal の abort の後に close しても、cancelled で 1 回だけ終わる", async () => {
    let done = false;
    const r = endOf(await run("hang", {}, async (e, h, ac) => { if (!done && isRunning(e)) { done = true; ac.abort(); await h.close(); } }));
    assert.equal(done, true);
    assert.equal(r.outcome, "cancelled");
  });
  it("close だけでも turn を止め、cancelled で 1 回だけ終わる", async () => {
    let done = false;
    const r = endOf(await run("hang", {}, async (e, h) => { if (!done && isRunning(e)) { done = true; await h.close(); } }));
    assert.equal(done, true);
    assert.equal(r.outcome, "cancelled");
  });
  it("timeoutMs（abort に時間がかかる model）: abort の完了と query の終端の後に run_end を出す（時系列）", async (t) => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    const t0 = Date.now();
    const r = endOf(await run("slow", { timeoutMs: 300 }, (e) => { if (e.kind === "run_end") log.push("run_end"); }));
    const ms = Date.now() - t0;
    delete G.__kurocoRealSdkLog;
    t.diagnostic(`時系列: ${log.join(" > ")}（${ms}ms）`);
    assert.deepEqual(log, ["abort:start", "query:end", "abort:done", "run_end"]);
    assert.ok(ms >= 400, `run_end は abort の完了の後（${ms}ms）`);
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
  });
  it("close（abort に時間がかかる model）: close は abort の完了と query の終端を待ってから戻り、abort は 1 回", async (t) => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    let done = false;
    const r = endOf(await run("slow", {}, async (e, h) => {
      if (e.kind === "run_end") log.push("run_end");
      if (!done && isRunning(e)) { done = true; await Promise.all([h.close(), h.close()]); log.push("close:done"); }
    }));
    delete G.__kurocoRealSdkLog;
    t.diagnostic(`時系列: ${log.join(" > ")}`);
    assert.equal(done, true);
    assert.deepEqual(log, ["abort:start", "query:end", "abort:done", "close:done", "run_end"]);
    assert.equal(r.outcome, "cancelled");
  });
  it("猶予超過（時間切れ起点・応答しない model）: 猶予の後、終了を確認できない error / timed_out で 1 回終わり、後の send は断る", async (t) => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    let sent: unknown;
    const t0 = Date.now();
    const r = endOf(await run("stuck", { timeoutMs: 100 }, async (e, h) => { if (e.kind === "run_end") sent = await h.send({ text: "more" }); }, { stopGraceMs: 150 }));
    const ms = Date.now() - t0;
    delete G.__kurocoRealSdkLog;
    t.diagnostic(`時系列: ${log.join(" > ")}（${ms}ms）/ message: ${r.error?.message} / send: ${JSON.stringify(sent)}`);
    assert.deepEqual(log, ["abort:start"]);
    assert.ok(ms >= 240, `猶予を待つ（${ms}ms）`);
    assert.equal(r.outcome, "error");
    assert.equal(r.timedOut, true);
    assert.equal(r.error?.code, "timed_out");
    assert.match(r.error?.message ?? "", /終了を確認できない/);
    assert.equal(r.reason, "stop_unconfirmed");
    assert.equal((sent as { accepted?: boolean }).accepted, false);
  });
  it("猶予超過（close 起点・応答しない model）: close は猶予の後に戻り、error / provider_error で 1 回終わる（cancelled にしない）", async (t) => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    let done = false;
    let closeMs = -1;
    const r = endOf(await run("stuck", {}, async (e, h) => {
      if (!done && isRunning(e)) { done = true; const t0 = Date.now(); await h.close(); closeMs = Date.now() - t0; }
    }, { stopGraceMs: 150 }));
    delete G.__kurocoRealSdkLog;
    t.diagnostic(`時系列: ${log.join(" > ")} / close ${closeMs}ms / message: ${r.error?.message}`);
    assert.equal(done, true);
    assert.deepEqual(log, ["abort:start"]);
    assert.ok(closeMs >= 140, `close は猶予を待つ（${closeMs}ms）`);
    assert.equal(r.outcome, "error");
    assert.notEqual(r.timedOut, true);
    assert.equal(r.error?.code, "provider_error");
    assert.match(r.error?.message ?? "", /終了を確認できない/);
    assert.equal(r.reason, "stop_unconfirmed");
  });
  /** stuck の model を guard で包み、最初の running で close する。close と run_end までの時間（ms）も返す。 */
  async function guardedClose(closeGraceMs: number, test?: { stopGraceMs?: number }): Promise<{ evs: RuntimeEvent[]; endMs: number; closeMs: number }> {
    const ac = new AbortController();
    const inner = startKurocoAgent({ agent: AGENT, modelKey: "stuck", sdk, options: { cwd: ROOT }, approval, mode: "worker", prompt: "hello" }, ac.signal, test);
    const h = guardHandle(inner, ac.signal, { mode: "worker", closeGraceMs });
    const evs: RuntimeEvent[] = [];
    let t0 = 0, endMs = -1, closeMs = -1;
    let closing: Promise<void> | undefined;
    for await (const e of h.events) {
      evs.push(e);
      if (!closing && isRunning(e)) { t0 = Date.now(); closing = h.close().then(() => { closeMs = Date.now() - t0; }); }
      if (e.kind === "run_end") endMs = Date.now() - t0;
    }
    await closing;
    return { evs, endMs, closeMs };
  }
  it("猶予超過を guard で包む（close 起点・実際の猶予）: 包みの猶予が KUROCO_CLOSE_GRACE_MS なら、印つきの run_end が外側へ 1 回届く（時系列）", async (t) => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    const r = await guardedClose(KUROCO_CLOSE_GRACE_MS);
    delete G.__kurocoRealSdkLog;
    const end = endOf(r.evs);
    t.diagnostic(`時系列: ${log.join(" > ")} / run_end ${r.endMs}ms / close ${r.closeMs}ms / 包みの猶予 ${KUROCO_CLOSE_GRACE_MS}ms / 外側の上限 ${KUROCO_CLOSE_TIMEOUT_MS}ms`);
    assert.deepEqual(log, ["abort:start"]);
    assert.ok(r.endMs >= 9_900, `adapter の猶予を待つ（${r.endMs}ms）`);
    assert.ok(r.endMs < KUROCO_CLOSE_GRACE_MS, `包みの猶予より先に届く（${r.endMs}ms）`);
    assert.ok(KUROCO_CLOSE_TIMEOUT_MS > KUROCO_CLOSE_GRACE_MS);
    assert.equal(end.outcome, "error");
    assert.equal(end.error?.code, "provider_error");
    assert.equal(end.reason, KUROCO_STOP_UNCONFIRMED);
  });
  it("猶予超過を guard で包む（対照）: 包みの猶予が adapter の猶予より短いと、包みが先に cancelled で終え、印は届かない", async (t) => {
    const r = await guardedClose(50, { stopGraceMs: 300 });
    const end = endOf(r.evs);
    t.diagnostic(`run_end ${r.endMs}ms / close ${r.closeMs}ms / outcome ${end.outcome} / reason ${end.reason}`);
    assert.equal(end.outcome, "cancelled");
    assert.notEqual(end.reason, KUROCO_STOP_UNCONFIRMED);
  });
  it("公式の checkOptions が拒む Options は、起動せず error で 1 回終わる", async (t) => {
    const r = endOf(await run("ok", { options: { cwd: ROOT, maxTurns: -1 } as KurocoAgentStart["options"] }));
    assert.equal(r.outcome, "error");
    assert.equal(r.error?.code, "provider_error");
    assert.equal(r.finalText, undefined);
    t.diagnostic(`checkOptions の拒否の message: ${r.error?.message}`);
  });
});

// 開いた入力の連続入力（Issue #91 の受入・Issue #135）: query は 1 回だけ。外側の入力口は AgentHandle.send。
describe("startKurocoAgent（実 SDK・開いた入力の連続入力）", () => {
  type Ev = RuntimeEvent & { result?: unknown; state?: string };
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const open = () => {
    const log: string[] = (G.__kurocoRealSdkLog = []);
    const h = startKurocoAgent({ agent: AGENT, modelKey: "multi", sdk, options: { cwd: ROOT }, approval, mode: "interactive" }, new AbortController().signal);
    const evs: Ev[] = [];
    const pump = (async () => { for await (const e of h.events) evs.push(e as Ev); })();
    const count = (kind: string): number => evs.filter((e) => e.kind === kind).length;
    const until = async (what: string, pred: () => boolean, ms = 5000): Promise<void> => {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error(`待ち切れ: ${what} / events: ${evs.map((e) => e.kind).join(",")} / log: ${log.join(",")}`);
        await sleep(10);
      }
    };
    return { log, h, evs, pump, count, until };
  };
  const turns = (evs: Ev[]): unknown[] => evs.filter((e) => e.kind === "turn_end").map((e) => e.result);

  it("query は 1 回。別の時刻の 2 件の send が同じ stream の turn_end で返り、空の間は待ち、close の後だけ終端する", async (t) => {
    const { log, h, evs, pump, count, until } = open();
    try {
      await sleep(200);
      assert.equal(count("run_end"), 0, "入力が空の間は終わらない");
      assert.equal(count("turn_end"), 0);
      assert.deepEqual(await h.send({ text: "A" }), { accepted: true, queued: false });
      await until("1 つ目の turn_end", () => count("turn_end") === 1);
      await sleep(200);
      assert.equal(count("run_end"), 0, "turn の result では終わらない");
      assert.equal(log.includes("query:end"), false);
      assert.deepEqual(await h.send({ text: "B" }), { accepted: true, queued: false });
      await until("2 つ目の turn_end", () => count("turn_end") === 2);
      await sleep(100);
      assert.equal(count("run_end"), 0);
      assert.deepEqual(log, ["query:start", "input:A", "input:B"]);
      assert.deepEqual(turns(evs), ["success", "success"]);
      await h.close();
      await pump;
      t.diagnostic(`時系列: ${log.join(" > ")} / events: ${evs.map((e) => e.kind).join(",")}`);
      assert.deepEqual(log, ["query:start", "input:A", "input:B", "query:end"]);
      const r = endOf(evs as RuntimeEvent[]);
      assert.equal(r.outcome, "ok");
      assert.equal(r.providerSessionId, "s-multi");
      assert.equal((await h.send({ text: "C" })).accepted, false);
    } finally {
      await h.close();
      await pump;
      delete G.__kurocoRealSdkLog;
    }
  });
  it("interrupt は turn だけを止める: interrupted の turn_end の後も同じ query が次の send を受ける", async (t) => {
    const { log, h, evs, pump, count, until } = open();
    try {
      assert.deepEqual(await h.send({ text: "hang-1" }), { accepted: true, queued: false });
      await until("running", () => evs.some(isRunning));
      await h.interrupt();
      await until("1 つ目の turn_end", () => count("turn_end") === 1);
      await sleep(100);
      assert.equal(count("run_end"), 0, "interrupt では終わらない");
      assert.deepEqual(await h.send({ text: "B" }), { accepted: true, queued: false });
      await until("2 つ目の turn_end", () => count("turn_end") === 2);
      assert.deepEqual(turns(evs), ["interrupted", "success"]);
      await h.close();
      await pump;
      t.diagnostic(`時系列: ${log.join(" > ")}`);
      assert.deepEqual(log, ["query:start", "input:hang-1", "abort", "input:B", "query:end"]);
      assert.equal(endOf(evs as RuntimeEvent[]).outcome, "ok");
    } finally {
      await h.close();
      await pump;
      delete G.__kurocoRealSdkLog;
    }
  });
  it("対照: 単発の prompt は従来どおり 1 回で終わり、後の send は断る", async () => {
    let sent: { accepted?: boolean } | undefined;
    const r = endOf(await run("ok", {}, async (e, h) => { if (e.kind === "run_end") sent = await h.send({ text: "more" }); }));
    assert.equal(r.outcome, "ok");
    assert.equal(r.finalText, "got:hello");
    assert.equal(sent?.accepted, false);
  });
});
