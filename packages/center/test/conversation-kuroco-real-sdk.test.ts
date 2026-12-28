/**
 * Center の接合（src/agents/kuroco-conversation.ts の kurocoAgent）を、実 SDK（@kuroco/runtime の試験用の隔離 instance）と合成の配布物で通す（Issue #135）。
 * 見る物: 開いた入力の連続入力。query は 1 回のまま、別の時刻の発言 2 件が同じ query へ届き、turn_end が 2 回返る。
 * 取得は手元の自己署名 HTTPS だけ。実 API・credential は使わない。配布物は試験用の合成で、実 plugin ではない。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createAgentConversation } from "../src/conversation/agent-conversation.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createRegistry, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { dummyManifest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { kurocoAgent, type KurocoAgentChoice } from "../src/agents/kuroco-conversation.js";

const AGENT = "agent-fx";
const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-kuroco-conv-real-"));

// 配布物の入口。配置先に node_modules は無いので、contract は同梱した dist を相対 path で読む。
const ENTRY = `import { defineModel } from './vendor/contract/dist/src/index.js';
export const multi = defineModel(() => {
  let stop = null;
  let aborted = false;
  const log = (s) => globalThis.__kurocoCenterRealSdkLog?.push(s);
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
`;
/** 配布物（同じ process で動く）が書く時系列の記録。 */
const G = globalThis as { __kurocoCenterRealSdkLog?: string[] };

let server: Server;
let sdk: NonNullable<KurocoAgentChoice["sdk"]>;

before(async () => {
  const pack = join(ROOT, "pack");
  mkdirSync(pack);
  const contract = dirname(dirname(dirname(fileURLToPath(import.meta.resolve("@kuroco/contract")))));
  mkdirSync(join(pack, "vendor", "contract", "dist"), { recursive: true });
  cpSync(join(contract, "dist", "src"), join(pack, "vendor", "contract", "dist", "src"), { recursive: true, dereference: true });
  cpSync(join(contract, "package.json"), join(pack, "vendor", "contract", "package.json"), { dereference: true });
  writeFileSync(join(pack, "agent.mjs"), ENTRY);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({ version: "1.0.0", agents: { [AGENT]: { entry: "./agent.mjs", models: [{ key: "multi", value: "v_multi" }], defaultModel: "multi" } } }));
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
  const mod = await import("../node_modules/@kuroco/runtime/dist/src/sdk.js");
  const iso = mod.createIsolatedSdkForTest();
  iso.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }) });
  const base = join(ROOT, "base");
  mkdirSync(base);
  iso.sdk.configure(base);
  await iso.sdk.loadAgent(url, { sha256 });
  sdk = iso.sdk as NonNullable<KurocoAgentChoice["sdk"]>;
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`待ち切れ: ${what} / log: ${(G.__kurocoCenterRealSdkLog ?? []).join(",")}`);
    await sleep(10);
  }
};

type Req = Parameters<ReturnType<ReturnType<typeof kurocoAgent>>["start"]>[0];
const REQ = { mode: "interactive", cwd: process.cwd(), profileRef: "", modelValue: null, env: {}, permissionPolicy: { mode: "default" } } as Req;

test("kurocoAgent → handle（実 SDK）: query は 1 回。別の時刻の send 2 件が同じ query へ届き、turn_end が 2 回。close の後だけ終端する", async (t) => {
  const log: string[] = (G.__kurocoCenterRealSdkLog = []);
  const h = kurocoAgent({ agent: AGENT, modelKey: "multi", sdk })(async () => ({ decision: "allow" })).start(REQ, new AbortController().signal);
  const evs: RuntimeEvent[] = [];
  const done = (async () => { for await (const e of h.events) evs.push(e); })();
  const count = (k: string): number => evs.filter((e) => e.kind === k).length;
  const send = (text: string) => h.send({ text } as Parameters<typeof h.send>[0]);
  try {
    await until("最初の status", () => count("status") >= 1);
    await sleep(200);
    assert.equal(count("run_end"), 0, "入力が空の間は終わらない");
    assert.deepEqual(await send("A"), { accepted: true, queued: false });
    await until("1 つ目の turn_end", () => count("turn_end") === 1);
    await sleep(200);
    assert.equal(count("run_end"), 0, "turn の result では終わらない");
    assert.deepEqual(await send("B"), { accepted: true, queued: false });
    await until("2 つ目の turn_end", () => count("turn_end") === 2);
    assert.deepEqual(log, ["query:start", "input:A", "input:B"]);
    assert.deepEqual(evs.filter((e) => e.kind === "turn_end").map((e) => (e as { result: string }).result), ["success", "success"]);
    await h.close();
    await done;
    t.diagnostic(`時系列: ${log.join(" > ")} / events: ${evs.map((e) => e.kind).join(",")}`);
    assert.deepEqual(log, ["query:start", "input:A", "input:B", "query:end"]);
    assert.equal(count("run_end"), 1);
    const r = (evs.at(-1) as { result: { outcome: string; providerSessionId?: string } }).result;
    assert.equal(r.outcome, "ok");
    assert.equal(r.providerSessionId, "s-multi");
    assert.equal((await send("C")).accepted, false);
  } finally {
    await h.close();
    await done;
    delete G.__kurocoCenterRealSdkLog;
  }
});

test("会話の管理（createAgentConversation）→ kurocoAgent → 実 SDK: 発言 2 件で query は 1 回、turn_end が 2 回、会話の id が渡る", async (t) => {
  const log: string[] = (G.__kurocoCenterRealSdkLog = []);
  const base = join(ROOT, "conv");
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const reg = createRegistry([{ manifest: dummyManifest("fake", "cli"), create: (d) => kurocoAgent({ agent: AGENT, modelKey: "multi", sdk })(d.approval) }]);
  const s = createAgentConversation({
    session: "sess", guard, hub, budget, askBroker: broker,
    agent: (approval) => reg.create("fake", { ...testDeps(), approval }),
    request: { cwd: process.cwd(), profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" } },
    onStateChange: () => {},
    onSessionId: () => {},
  });
  const kinds = () => hub.page("sess", { latest: true }, 200).events.map((e) => e.kind);
  const turnEnds = () => kinds().filter((k) => k === "turn_end").length;
  try {
    assert.deepEqual(await s.start(), { ok: true });
    assert.equal(await s.send("A", { kind: "web", id: "c1" }), true);
    await until("1 つ目の turn_end", () => turnEnds() === 1 && s.state === "ready");
    await sleep(200);
    assert.equal(await s.send("B", { kind: "web", id: "c2" }), true);
    await until("2 つ目の turn_end", () => turnEnds() === 2 && s.state === "ready");
    assert.deepEqual(log, ["query:start", "input:A", "input:B"]);
    assert.equal(kinds().filter((k) => k === "user_message").length, 2);
    assert.equal(s.sessionId, "s-multi");
  } finally {
    await s.stop();
    t.diagnostic(`時系列: ${log.join(" > ")}`);
    assert.equal(log.filter((x) => x === "query:start").length, 1);
    delete G.__kurocoCenterRealSdkLog;
  }
});
