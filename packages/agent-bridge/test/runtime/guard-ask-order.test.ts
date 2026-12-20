/**
 * 許可の問いを、event と同じ順で host に渡す（印 ask_order）。決まりは docs/design/agent-plugins.md「問いの順」。
 * 時間では待たず、host が読み終えた所・送信の返事を、test が開ける口で決める。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRegistry, type AgentHandle, type ApprovalDecision, type RuntimeEvent, type SendReceipt, type ToolApproval } from "../../src/runtime/index.ts";
import { dummyCapabilities, dummyManifest, testDeps } from "../../src/runtime/testing/index.ts";

const turns = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const note = (code: string): RuntimeEvent => ({ kind: "notice", level: "info", code, text: code });

/** 偽の plugin。ask は「印を流して問いを呼ぶ」本物の plugin と同じ形 */
function setup(approve: ToolApproval = async () => ({ decision: "allow" })) {
  const queue: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (e: RuntimeEvent) => { queue.push(e); wake?.(); wake = null; };
  let approval!: ToolApproval;
  let reply!: (r: SendReceipt) => void;
  const log: string[] = [];
  const handle: AgentHandle = {
    capabilities: dummyCapabilities,
    events: (async function* () {
      while (true) {
        const e = queue.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    send: () => new Promise<SendReceipt>((r) => { reply = r; }),
    async interrupt() {}, async setModel() {}, async setPermissionMode() {},
    async close() { push({ kind: "run_end", result: { outcome: "cancelled" } }); },
  };
  const reg = createRegistry([{ manifest: dummyManifest("fake", "cli"), create: (deps) => { approval = deps.approval; return { probe: async () => ({ available: true }), start: () => handle }; } }]);
  const h = reg.create("fake", { ...testDeps(), approval: (r) => { log.push(`ask:${r.askId}`); return approve(r); } })
    .start({ mode: "interactive", cwd: "/", profileRef: "", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "" } }, new AbortController().signal);
  const ask = (askId: string, signal = new AbortController().signal, inOrder = true): Promise<ApprovalDecision> => {
    if (inOrder) push({ kind: "ask_order", askId });
    return approval({ askId, toolName: "Bash", input: {}, mode: "interactive", signal, ...(inOrder ? { inOrder: true as const } : {}) });
  };
  const read = async () => { for await (const e of h.events) log.push(e.kind === "notice" ? e.code : e.kind); };
  return { h, push, ask, read, log, reply: (r: SendReceipt) => reply(r) };
}

describe("asks reach the host in the order of events", () => {
  it("an ask is shown after the events emitted before it, and before the later ones; the mark itself is not delivered", async () => {
    const t = setup();
    void t.read();
    t.push(note("tool"));
    const decision = t.ask("q1");
    t.push(note("after"));
    assert.deepEqual(await decision, { decision: "allow" });
    await turns();
    assert.deepEqual(t.log, ["tool", "ask:q1", "after"]);
    await t.h.close();
  });

  it("an ask waits until a slow host has read the earlier events", async () => {
    const t = setup();
    const reader = t.h.events[Symbol.asyncIterator]();
    t.push(note("first"));
    await reader.next(); // 読み始めた host が、次をまだ求めていない
    t.push(note("tool"));
    const decision = t.ask("q1");
    await turns();
    assert.deepEqual(t.log, [], "読み終えるまで見せない");
    await reader.next(); // "tool" を受けた。処理が終わって次を求めるまでは見せない
    await turns();
    assert.deepEqual(t.log, []);
    void reader.next();
    await decision;
    assert.deepEqual(t.log, ["ask:q1"]);
    await t.h.close();
  });

  it("an ask is shown at once when nobody has started reading the events (a host without an event reader must not hang)", async () => {
    const t = setup();
    t.push(note("tool"));
    assert.deepEqual(await t.ask("q1"), { decision: "allow" });
    assert.deepEqual(t.log, ["ask:q1"]);
    await t.h.close();
  });

  it("an ask cancelled before its turn is denied and never shown", async () => {
    const t = setup();
    const ac = new AbortController();
    void t.read();
    t.push(note("tool"));
    const decision = t.ask("q1", ac.signal);
    ac.abort();
    assert.deepEqual(await decision, { decision: "deny", reason: "cancelled" });
    await turns();
    assert.deepEqual(t.log, ["tool"]);
    assert.deepEqual(await t.ask("q2", ac.signal), { decision: "deny", reason: "cancelled" }, "取り消し済みの問いも見せない");
    await t.h.close();
  });

  it("an ask still behind the terminal when the run ends is denied, not left hanging", async () => {
    const t = setup();
    const reader = t.h.events[Symbol.asyncIterator]();
    t.push(note("first"));
    await reader.next();
    t.push(note("tool"));
    const decision = t.ask("q1"); // 取り消し（signal）を忘れた plugin
    await reader.return!();
    assert.deepEqual(await decision, { decision: "deny", reason: "cancelled" });
    assert.deepEqual(t.log, []);
  });

  it("an ask during a pending send is shown at once, with the events held before it (the send may be waiting for the answer)", async () => {
    const t = setup();
    void t.read();
    const sent = t.h.send({ text: "more" });
    await turns();
    t.push(note("tool"));
    const decision = t.ask("q1");
    assert.deepEqual(await decision, { decision: "allow" });
    assert.deepEqual(t.log, ["tool", "ask:q1"]);
    t.push(note("later"));
    await turns();
    assert.deepEqual(t.log, ["tool", "ask:q1"], "送信の返事の前の event は、今までどおり返事の後");
    t.reply({ accepted: true, queued: true });
    await sent;
    await turns();
    assert.deepEqual(t.log, ["tool", "ask:q1", "later"]);
    await t.h.close();
  });

  it("without the mark the ask goes to the host as before; a host that throws rejects the ask", async () => {
    const t = setup(() => { throw new Error("host boom"); });
    void t.read();
    await assert.rejects(() => t.ask("q1", undefined, false), /host boom/);
    await assert.rejects(() => t.ask("q2"), /host boom/);
    await t.h.close();
  });

  it("two asks in one go keep their order, even with the same id", async () => {
    const t = setup(async (r) => ({ decision: "deny", reason: String((r.input as { n?: number }).n ?? r.askId) }));
    void t.read();
    const all = [t.ask("q1"), t.ask("q1"), t.ask("q2")];
    assert.equal((await Promise.all(all)).length, 3);
    assert.deepEqual(t.log, ["ask:q1", "ask:q1", "ask:q2"]);
    await t.h.close();
  });
});
