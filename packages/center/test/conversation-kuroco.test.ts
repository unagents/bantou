/**
 * Kuroco の Model で動かす会話の接合（src/agents/kuroco-conversation.ts）の test（Issue #135）。
 * 偽の SDK（agents・createAgent）が偽の Model を返す。本物の Kuroco・CLI・API は起こさない。
 * 見る物: 起動・再開・Options への写し・abort・result（success / error）・権限・終わり（run_end は 1 回）・配置されていない agent。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createAgentConversation } from "../src/conversation/agent-conversation.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createRegistry, type RuntimeEvent, type ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";
import { dummyManifest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import type { Message, Options, PromptInput } from "@kuroco/contract";
import { kurocoAgent, type KurocoAgentChoice } from "../src/agents/kuroco-conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-kuroco-conv-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** 偽の SDK。発言の文で turn の形を選ぶ: ask = 許可を問う、hang = abort まで待つ、fail = error の result、throw = stream の失敗。 */
function fakeSdk() {
  const log = { options: [] as Options[], perms: [] as unknown[], aborts: 0, created: [] as string[] };
  let stopTurn: (() => void) | null = null;
  const model = (options: Options) => ({
    async *query({ prompt }: { prompt: unknown }): AsyncIterable<Message> {
      const sessionId = options.resume ?? "ks1";
      let i = 0;
      for await (const p of prompt as AsyncIterable<PromptInput>) {
        const text = p.text ?? "";
        yield { kind: "user_message", sessionId, text, from: { kind: "kuroco" }, queued: false };
        yield { kind: "assistant_block", sessionId, messageId: `m${++i}`, index: 0, block: "text", text: `re:${text}` };
        if (text === "ask") log.perms.push(await options.canUseTool!("Bash", { command: "ls" }, { toolUseId: `tool-${i}` }));
        if (text === "hang") {
          await new Promise<void>((r) => { stopTurn = r; });
          stopTurn = null;
          yield { kind: "result", sessionId, type: "aborted" };
          continue;
        }
        if (text === "fail") { yield { kind: "result", sessionId, type: "error", error: { code: "provider_error", message: "boom" } }; continue; }
        if (text === "throw") throw new Error("stream broke");
        yield { kind: "result", sessionId, type: "success", finalText: `re:${text}` };
      }
    },
    async abort() { log.aborts++; stopTurn?.(); },
  });
  const sdk = {
    agents: { demo: { defaultModel: "m1", models: [{ key: "m1" }, { key: "m2" }] } },
    async createAgent(name: string, options: Options) { log.created.push(name); log.options.push(options); return { m1: () => model(options), m2: () => model(options) }; },
  } as unknown as NonNullable<KurocoAgentChoice["sdk"]>;
  return { sdk, log };
}

type Req = Parameters<ReturnType<ReturnType<typeof kurocoAgent>>["start"]>[0];
const REQ = { mode: "interactive", cwd: process.cwd(), profileRef: "", modelValue: null, env: { A: "1" }, permissionPolicy: { mode: "default" } } as Req;

function run(choice: KurocoAgentChoice, approval: ToolApproval = async () => ({ decision: "allow" }), req: Req = REQ) {
  const ac = new AbortController();
  const h = kurocoAgent(choice)(approval).start(req, ac.signal);
  const evs: RuntimeEvent[] = [];
  const done = (async () => { for await (const e of h.events) evs.push(e); })();
  const kinds = () => evs.map((e) => e.kind);
  const count = (k: string) => kinds().filter((x) => x === k).length;
  return { h, evs, ac, done, kinds, count };
}

test("起動: Options へ cwd・env・許可の方式が渡り、最初の idle の後に発言が流れる（user_message は流さない）", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  assert.deepEqual(log.created, ["demo"]);
  const o = log.options[0]!;
  assert.equal(o.cwd, process.cwd());
  assert.deepEqual(o.env, { A: "1" });
  assert.equal(o.permissionMode, "default");
  assert.equal(o.resume, undefined);
  assert.equal(o.mcpServers, undefined);
  assert.equal(o.systemPrompt, undefined);
  assert.deepEqual(await r.h.send({ text: "q1" } as Parameters<typeof r.h.send>[0]), { accepted: true, queued: false });
  await until(() => r.count("turn_end") === 1);
  assert.equal(r.count("user_message"), 0);
  assert.deepEqual(r.evs.find((e) => e.kind === "provider_session"), { kind: "provider_session", id: "ks1", prev: null });
  assert.deepEqual(r.evs.find((e) => e.kind === "turn_end"), { kind: "turn_end", result: "success" });
  const k = r.kinds();
  assert.ok(k.indexOf("assistant_block") < k.indexOf("turn_end"));
  assert.equal(k.at(-1), "status");
  await r.h.close();
  await r.done;
  assert.deepEqual(r.evs.at(-1), { kind: "run_end", result: { outcome: "ok", providerSessionId: "ks1" } });
  assert.equal(r.count("run_end"), 1);
});

test("再開・model の key・MCP・追加の指示が Options へ渡る", async () => {
  const { sdk, log } = fakeSdk();
  const req = {
    ...REQ,
    resumeRef: "old",
    instructions: "inst",
    mcpServers: [{ name: "x", type: "stdio", command: "c" }],
    providerOptions: { claude: { mcpConfig: JSON.stringify({ mcpServers: { y: { type: "http", url: "https://example.test/mcp" } } }) } },
  } as Req;
  const r = run({ agent: "demo", modelKey: "m2", sdk }, undefined, req);
  await until(() => r.kinds().includes("status"));
  const o = log.options[0]!;
  assert.equal(o.resume, "old");
  assert.deepEqual(o.mcpServers, { y: { type: "http", url: "https://example.test/mcp" }, x: { type: "stdio", command: "c" } });
  assert.equal((o.systemPrompt as { append?: string }).append, "inst");
  await r.h.send({ text: "q" } as Parameters<typeof r.h.send>[0]);
  await until(() => r.count("turn_end") === 1);
  assert.deepEqual(r.evs.find((e) => e.kind === "provider_session"), { kind: "provider_session", id: "old", prev: null });
  r.ac.abort();
  await r.done;
});

test("path の mcpConfig は渡さず notice を出す", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk }, undefined, { ...REQ, providerOptions: { claude: { mcpConfig: "/tmp/mcp.json" } } } as Req);
  await until(() => r.kinds().includes("notice"));
  assert.equal(log.options[0]!.mcpServers, undefined);
  assert.equal((r.evs.find((e) => e.kind === "notice") as { code: string }).code, "kuroco_mcp_config_unreadable");
  r.ac.abort();
  await r.done;
});

test("abort: 動いている turn を止めると interrupted で終わり、実行は続く。止める turn が無い時は not_running", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await assert.rejects(r.h.interrupt(), (e: unknown) => (e as { code?: string }).code === "not_running");
  await r.h.send({ text: "hang" } as Parameters<typeof r.h.send>[0]);
  await until(() => r.kinds().includes("assistant_block"));
  await r.h.interrupt();
  await until(() => r.count("turn_end") === 1);
  assert.equal(log.aborts, 1);
  assert.deepEqual(r.evs.find((e) => e.kind === "turn_end"), { kind: "turn_end", result: "interrupted" });
  assert.equal(r.count("run_end"), 0);
  await r.h.send({ text: "q2" } as Parameters<typeof r.h.send>[0]);
  await until(() => r.count("turn_end") === 2);
  assert.deepEqual(r.evs.filter((e) => e.kind === "turn_end")[1], { kind: "turn_end", result: "success" });
  await r.h.close();
  await r.done;
});

test("result の error は理由つきの turn_end。stream の失敗は run_end の error を 1 回", async () => {
  const { sdk } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await r.h.send({ text: "fail" } as Parameters<typeof r.h.send>[0]);
  await until(() => r.count("turn_end") === 1);
  assert.deepEqual(r.evs.find((e) => e.kind === "turn_end"), { kind: "turn_end", result: "error", reason: "boom" });
  await r.h.send({ text: "throw" } as Parameters<typeof r.h.send>[0]);
  await r.done;
  assert.deepEqual(r.evs.at(-1), { kind: "run_end", result: { outcome: "error", error: { code: "provider_error", message: "stream broke" }, providerSessionId: "ks1" } });
  assert.equal(r.count("run_end"), 1);
  assert.equal((await r.h.send({ text: "after" } as Parameters<typeof r.h.send>[0])).accepted, false);
});

test("権限: canUseTool が approval へ渡り、allow（updatedInput）・deny（理由）が Kuroco の形で返る", async () => {
  const { sdk, log } = fakeSdk();
  const asked: { askId: string; toolName: string; input: unknown }[] = [];
  const answers: Awaited<ReturnType<ToolApproval>>[] = [{ decision: "allow", updatedInput: { command: "ls -la" } }, { decision: "deny", reason: "no" }, { decision: "allow" }];
  const r = run({ agent: "demo", sdk }, async (q) => { asked.push({ askId: q.askId, toolName: q.toolName, input: q.input }); return answers.shift()!; });
  await until(() => r.kinds().includes("status"));
  for (let n = 1; n <= 3; n++) {
    await r.h.send({ text: "ask" } as Parameters<typeof r.h.send>[0]);
    await until(() => r.count("turn_end") === n);
  }
  assert.deepEqual(asked, [1, 2, 3].map((n) => ({ askId: `tool-${n}`, toolName: "Bash", input: { command: "ls" } })));
  assert.deepEqual(log.perms, [{ behavior: "allow", updatedInput: { command: "ls -la" } }, { behavior: "deny", message: "no" }, { behavior: "allow" }]);
  await r.h.close();
  await r.done;
});

test("signal の abort は動いている turn を止め、run_end は cancelled を 1 回", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await r.h.send({ text: "hang" } as Parameters<typeof r.h.send>[0]);
  await until(() => r.kinds().includes("assistant_block"));
  r.ac.abort();
  await r.done;
  assert.equal(log.aborts, 1);
  assert.equal((r.evs.at(-1) as { result: { outcome: string } }).result.outcome, "cancelled");
  assert.equal(r.count("run_end"), 1);
});

test("配置されていない agent・無い model の key は、起動せず run_end の error", async () => {
  for (const choice of [{ agent: "none" }, { agent: "demo", modelKey: "zz" }]) {
    const { sdk, log } = fakeSdk();
    const r = run({ ...choice, sdk });
    await r.done;
    assert.deepEqual(log.created, []);
    assert.deepEqual(r.kinds(), ["run_end"]);
    assert.equal((r.evs[0] as { result: { outcome: string } }).result.outcome, "error");
  }
});

test("会話の管理（registry の包み・hub・ask-broker）を通す: user_message は center の 1 つだけ、会話の id が渡り、deny が Kuroco へ返る", async () => {
  const { sdk, log } = fakeSdk();
  const base = join(ROOT, "conv");
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const ids: string[] = [];
  const reg = createRegistry([{ manifest: dummyManifest("fake", "cli"), create: (d) => kurocoAgent({ agent: "demo", sdk })(d.approval) }]);
  const s = createAgentConversation({
    session: "sess", guard, hub, budget, askBroker: broker,
    agent: (approval) => reg.create("fake", { ...testDeps(), approval }),
    request: { cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" } },
    onStateChange: () => {},
    onSessionId: (id) => ids.push(id),
  });
  const kinds = () => hub.page("sess", { latest: true }, 200).events.map((e) => e.kind);
  try {
    assert.deepEqual(await s.start(), { ok: true });
    assert.equal(await s.send("q1", { kind: "web", id: "c1" }), true);
    await until(() => kinds().includes("turn_end") && s.state === "ready");
    assert.equal(kinds().filter((k) => k === "user_message").length, 1);
    assert.ok(kinds().includes("assistant_block"));
    assert.equal(s.sessionId, "ks1");
    assert.deepEqual(ids, ["ks1"]);
    await s.send("ask");
    await until(() => broker.pending().length === 1);
    assert.equal(broker.pending()[0]!.toolName, "Bash");
    broker.answer(broker.pending()[0]!.askId, { decision: "deny", message: "no" }, { kind: "web" });
    await until(() => log.perms.length === 1);
    assert.deepEqual(log.perms[0], { behavior: "deny", message: "no" });
  } finally {
    await s.stop();
  }
});

const send = (r: ReturnType<typeof run>, text: string) => r.h.send({ text } as Parameters<typeof r.h.send>[0]);
const codeOf = (c: string) => (e: unknown) => (e as { code?: string }).code === c;

test("close: 動いている turn を止めて終わる。close の後の send は受けない", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await send(r, "hang");
  await until(() => r.kinds().includes("assistant_block"));
  await r.h.close();
  assert.equal((await send(r, "after")).accepted, false);
  await r.done;
  assert.equal(log.aborts, 1);
  assert.equal(r.count("run_end"), 1);
  assert.equal((r.evs.at(-1) as { result: { outcome: string } }).result.outcome, "ok");
  await assert.rejects(r.h.interrupt(), codeOf("run_closed"));
});

test("signal の abort は、積んだ次の発言を始めない", async () => {
  const { sdk } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await send(r, "hang");
  await send(r, "q2");
  await until(() => r.kinds().includes("assistant_block"));
  r.ac.abort();
  await r.done;
  assert.equal(r.count("assistant_block"), 1);
  assert.equal(r.count("run_end"), 1);
});

test("abort 済みの signal で始めると、発言を受けず run_end の cancelled だけ", async () => {
  const { sdk } = fakeSdk();
  const ac = new AbortController();
  ac.abort();
  const h = kurocoAgent({ agent: "demo", sdk })(async () => ({ decision: "allow" })).start(REQ, ac.signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  assert.deepEqual(evs, [{ kind: "run_end", result: { outcome: "cancelled" } }]);
});

test("interrupt: turn の始まる前は turn_starting。発言を 2 つ積んだ時は今の turn だけ止まり、次が動く。status は idle・running が交互", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  // send と同じ tick（Model からまだ何も来ていない）
  const sent = send(r, "hang");
  await assert.rejects(r.h.interrupt(), codeOf("turn_starting"));
  await sent;
  await send(r, "q2");
  await until(() => r.kinds().includes("assistant_block"));
  await r.h.interrupt();
  await until(() => r.count("turn_end") === 2);
  assert.equal(log.aborts, 1);
  assert.deepEqual(r.evs.filter((e) => e.kind === "turn_end").map((e) => (e as { result: string }).result), ["interrupted", "success"]);
  assert.deepEqual(r.evs.filter((e) => e.kind === "status").map((e) => (e as { state: string }).state), ["idle", "running", "idle", "running", "idle"]);
  await assert.rejects(r.h.interrupt(), codeOf("not_running"));
  await r.h.close();
  await r.done;
});

test("新しい会話の id は Options の sessionId へ。渡していない設定は notice に名前を出す", async () => {
  const { sdk, log } = fakeSdk();
  const req = { ...REQ, newSessionId: "new1", modelValue: "mv", providerOptions: { claude: { settings: "{}", pluginDirs: ["/p"] }, codex: { writableRoots: ["/w"] } } } as Req;
  const r = run({ agent: "demo", sdk }, undefined, req);
  await until(() => r.kinds().includes("notice"));
  assert.equal(log.options[0]!.sessionId, "new1");
  assert.equal(log.options[0]!.resume, undefined);
  const n = r.evs.find((e) => e.kind === "notice") as { code: string; text: string };
  assert.equal(n.code, "kuroco_options_not_passed");
  for (const k of ["modelValue", "claude.pluginDirs", "claude.settings", "codex.writableRoots"]) assert.ok(n.text.includes(k), k);
  r.ac.abort();
  await r.done;
});

test("添付は渡さず notice を出す", async () => {
  const { sdk } = fakeSdk();
  const r = run({ agent: "demo", sdk });
  await until(() => r.kinds().includes("status"));
  await r.h.send({ text: "q", attachments: [{ ref: { id: "a" }, path: "/tmp/a.png", image: true }] } as unknown as Parameters<typeof r.h.send>[0]);
  await until(() => r.count("turn_end") === 1);
  assert.equal((r.evs.find((e) => e.kind === "notice") as { code: string }).code, "kuroco_attachments_not_passed");
  await r.h.close();
  await r.done;
});

test("権限: approval が失敗した時は deny を Kuroco へ返す", async () => {
  const { sdk, log } = fakeSdk();
  const r = run({ agent: "demo", sdk }, async () => { throw new Error("broker down"); });
  await until(() => r.kinds().includes("status"));
  await send(r, "ask");
  await until(() => r.count("turn_end") === 1);
  const p = log.perms[0] as { behavior: string; message: string };
  assert.equal(p.behavior, "deny");
  assert.ok(p.message.includes("broker down"));
  await r.h.close();
  await r.done;
});
