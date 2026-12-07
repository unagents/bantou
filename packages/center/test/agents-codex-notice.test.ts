import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCodexEnqueueNotice, codexSendText } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession, SendPlan } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { createNoticeDelivery, splitMessage, NOTICE_MAX_CHARS } from "../src/notice-delivery.js";
import { createSleepGate } from "../src/sleep-gate.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { registerSessionTools } from "../src/tools.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/registry.js";

const fake = fileURLToPath(new URL("./helpers/fake-codex.mjs", import.meta.url));
const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };
const work = mkdtempSync(join(process.cwd(), "tmp-notice-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

/** 偽の端末と偽の記録の読み手を持つ session。 */
function rig(o: { state: SessionActivity; running?: boolean; firstTurnStarted?: boolean; afterAbort?: boolean; exit?: number; transcript?: "arrives" | "never" }) {
  const written: Buffer[] = [];
  const queued: string[][] = [];
  const logFile = join(work, `q-${Math.random().toString(36).slice(2)}.log`);
  const session: NoticeSession = {
    running: o.running ?? true,
    state: () => o.state,
    firstTurnStarted: o.firstTurnStarted ?? true,
    afterAbort: o.afterAbort ?? false,
    write: async (p: SendPlan) => void written.push(...p.steps.map((s) => s.bytes)),
  };
  const seen: { text: string; timeoutMs: number }[] = [];
  const notice = createCodexEnqueueNotice({
    runQueue: (args, env) =>
      new Promise((resolve) => {
        execFile(process.execPath, [fake, ...args], { env: { ...process.env, ...env, FAKE_CODEX_QUEUE_LOG: logFile, FAKE_CODEX_QUEUE_EXIT: String(o.exit ?? 0) } }, (e) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0 }));
      }).then((r) => {
        if (existsSync(logFile)) for (const l of readFileSync(logFile, "utf8").split("\n").filter(Boolean)) queued.push(JSON.parse(l).argv);
        return r as { code: number };
      }),
    confirm: async (i) => (seen.push({ text: i.text, timeoutMs: i.timeoutMs }), (o.transcript ?? "arrives") === "arrives" && i.timeoutMs > 0),
    log: () => {},
    timeoutMs: 50,
  });
  return { session, written, queued, seen, notice };
}
const call = (r: ReturnType<typeof rig>, text = "hello", conversationId: string | undefined = "c1") => r.notice({ conversationId, text, home, session: r.session });

test("sendText: 許可待ち・質問・作業中・状態不明は書かない。待機中だけ paste + 別の Enter。! は空白を足す", () => {
  for (const [st, why] of [["needs-input", "awaiting-user"], ["unknown", "state-unknown"], ["working", "working"]] as const) {
    assert.deepEqual(codexSendText("x", st), { send: false, reason: why });
  }
  const d = codexSendText("!rm", "idle");
  assert.ok(d.send);
  assert.equal(d.plan.steps.length, 2);
  assert.equal(d.plan.steps[0].bytes.toString(), "\x1b[200~ !rm\x1b[201~");
  assert.equal(d.plan.steps[1].bytes.toString(), "\r");
  const inj = codexSendText("a\x1b[201~b", "idle");
  assert.ok(inj.send && !inj.plan.steps[0].bytes.toString().slice(6, -6).includes("\x1b"));
});

test("待機中・作業中・許可待ち: queue で入れる（端末へは何も書かない。書きかけに触れない）。! も文のまま", async () => {
  for (const st of ["idle", "working", "needs-input"] as const) {
    const r = rig({ state: st });
    const res = await call(r, "!hello");
    assert.ok(res.queued);
    assert.equal(await res.delivered, true);
    assert.equal(r.written.length, 0, st);
    assert.deepEqual(r.queued, [["queue", "--thread", "c1", "--message", "!hello"]]);
  }
});

test("queue は CODEX_HOME を渡す。exit 1 は入れられない（理由つき）", async () => {
  const r = rig({ state: "idle", exit: 1 });
  const res = await call(r);
  assert.deepEqual(res, { queued: false, reason: "queue-exit-1" });
});

test("中断の後の待機中・最初の turn の前の待機中: 端末へ paste + Enter。queue は使わない", async () => {
  for (const o of [{ afterAbort: true }, { firstTurnStarted: false }]) {
    const r = rig({ state: "idle", ...o });
    const res = await call(r);
    assert.ok(res.queued);
    assert.equal(r.queued.length, 0);
    assert.equal(r.written.length, 2);
    assert.equal(r.written[1].toString(), "\r");
  }
});

test("中断の後・最初の turn の前でも、許可待ち・作業中・状態不明は端末に書かない（許可されない）", async () => {
  for (const st of ["needs-input", "working", "unknown"] as const) {
    for (const o of [{ afterAbort: true }, { firstTurnStarted: false }]) {
      const r = rig({ state: st, ...o });
      const res = await call(r);
      // 中断後でも待機中でなければ queue（今の turn の後に始まる。端末には書かない）。最初の turn の前は入れられない
      assert.equal(res.queued, o.afterAbort === true, `${st}`);
      assert.equal(r.written.length, 0);
    }
  }
});

test("止まっている・眠っている session には入れない", async () => {
  const r = rig({ state: "idle", running: false });
  assert.deepEqual(await call(r), { queued: false, reason: "not-running" });
  assert.equal(r.queued.length, 0);
  assert.equal(r.written.length, 0);
});

test("届いた事の確かめ: 記録に出れば true、出なければ false。recheck は入れ直さない", async () => {
  const ok = rig({ state: "idle" });
  const a = await call(ok);
  assert.ok(a.queued && (await a.delivered));
  const ng = rig({ state: "idle", transcript: "never" });
  const b = await call(ng);
  assert.ok(b.queued);
  assert.equal(await b.delivered, false);
  assert.equal(await b.recheck(), false);
  assert.equal(ng.queued.length, 1, "queue は 1 回だけ");
});

test("delivery: 入れられない間は預かり、poke で入れる。続けて来た message は 1 つにまとめる。2 回入れない", async () => {
  const logs: string[] = [];
  const calls: string[] = [];
  let ok = false;
  const d = createNoticeDelivery({
    enqueue: async (_s, t) => (ok ? (calls.push(t), { queued: true, delivered: Promise.resolve(true), recheck: async () => true }) : { queued: false, reason: "awaiting-user" }),
    log: (m) => logs.push(m),
  });
  d.submit("s", { from: "a-cap", text: "one" });
  d.submit("s", { from: "b-cap", text: "two" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 0);
  assert.equal(d.pendingCount("s"), 2);
  ok = true;
  await d.poke("s");
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "[messenger message from a-cap]\none\n\n[messenger message from b-cap]\ntwo");
  await d.poke("s");
  assert.equal(calls.length, 1);
  assert.ok(logs.every((l) => !l.includes("one")));
});

test("delivery: 届かなければ log 1 行（本文なし）。次の poke で記録を確かめるだけで入れ直さない。次の message はその後", async () => {
  const logs: string[] = [];
  let enq = 0;
  let rechecks = 0;
  let seen = false;
  const d = createNoticeDelivery({
    enqueue: async () => (enq++, { queued: true, delivered: Promise.resolve(false), recheck: async () => (rechecks++, seen) }),
    log: (m) => logs.push(m),
  });
  d.submit("s", { from: "x", text: "SECRET" });
  await new Promise((r) => setTimeout(r, 10));
  d.submit("s", { from: "x", text: "next" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(enq, 1);
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("SECRET"));
  await d.poke("s");
  assert.equal(enq, 1, "確かめただけ");
  assert.equal(rechecks, 1);
  seen = true;
  await d.poke("s");
  assert.equal(rechecks, 2);
  assert.equal(enq, 2, "届いた後に次の message");
});

test("長い message は割る（捨てない）", () => {
  const parts = splitMessage({ from: "x", text: "あ".repeat(NOTICE_MAX_CHARS * 2 + 1) });
  assert.equal(parts.length, 3);
  assert.ok(parts[0].startsWith("[messenger message from x (1/3)]"));
  assert.equal(parts.join("").split("あ").length - 1, NOTICE_MAX_CHARS * 2 + 1);
});

/** 偽の身代わり client。 */
function fakeClient() {
  let handler: ((m: LinkInbound) => void) | null = null;
  let connects = 0;
  let closes = 0;
  const c: LinkClient = {
    connect: async () => void connects++,
    close: async () => void closes++,
    send: async () => {},
    onMessage: (h) => ((handler = h as never), () => {}),
  };
  return { c, push: (m: LinkInbound) => handler!(m), connects: () => connects, closes: () => closes };
}
const flush = () => new Promise((r) => setTimeout(r, 10));

test("gate(persistent): 起きている間の着信は起こさず会話へ。眠る・起きるで登録を付け外ししない。眠っている間の着信は起こしてから入れる", async () => {
  const f = fakeClient();
  const got: string[] = [];
  const woke: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => f.c,
    wake: async (n) => {
      woke.push(n);
      await gate.sync(n, false, { persistent: true });
    },
    deliver: async () => ({ ok: true, to: "x" }),
    deliverAwake: (n, m) => got.push(`${n}:${m.text}`),
    peerName: (n) => `${n}-cap`,
    log: () => {},
  });
  await gate.sync("s", false, { persistent: true });
  f.push({ from_name: "o", text: "awake" });
  assert.deepEqual(got, ["s:awake"]);
  assert.equal(woke.length, 0);
  await gate.sync("s", true, { persistent: true });
  assert.equal(f.connects(), 1);
  assert.equal(f.closes(), 0);
  f.push({ from_name: "o", text: "asleep1" });
  f.push({ from_name: "o", text: "asleep2" });
  await flush();
  assert.deepEqual(woke, ["s"]);
  assert.deepEqual(got, ["s:awake", "s:asleep1", "s:asleep2"]);
  assert.equal(f.connects(), 1);
  assert.equal(f.closes(), 0);
  await gate.close();
});

test("gate(claude 相当: persistent なし): 従来どおり。起きている間は身代わりを置かず、眠ると置く", async () => {
  const f = fakeClient();
  const gate = createSleepGate({ clientFactory: () => f.c, wake: async () => {}, deliver: async () => ({ ok: true, to: "x" }), deliverAwake: () => assert.fail("使わない"), peerName: (n) => n, log: () => {} });
  await gate.sync("s", false);
  assert.deepEqual(gate.standingIn(), []);
  await gate.sync("s", true);
  assert.deepEqual(gate.standingIn(), ["s"]);
  await gate.close();
});

test("送る道具: 送り手は owner（引数に from は無い）。messenger を渡した時だけ出る。claude の一覧は変わらない", async () => {
  const names = (deps: Record<string, unknown>): string[] => {
    const s = new McpServer({ name: "t", version: "1" });
    registerSessionTools(s, { remotes: {} as never, owner: "pm1", ...deps });
    return Object.keys((s as unknown as { _registeredTools: Record<string, unknown> })._registeredTools).sort();
  };
  const base = names({});
  assert.ok(!base.includes("message_send") && !base.includes("message_peers"));
  assert.equal(CLAUDE_CAPABILITIES.messenger, "in-session");
  const sent: string[][] = [];
  const s = new McpServer({ name: "t", version: "1" });
  registerSessionTools(s, { remotes: {} as never, owner: "pm1", messenger: { send: async (o, to, t) => void sent.push([o, to, t]), peers: async () => [{ name: "z" }] } });
  const tools = (s as unknown as { _registeredTools: Record<string, { handler: (a: unknown) => Promise<{ content: { text: string }[] }>; inputSchema?: { shape?: Record<string, unknown> } }> })._registeredTools;
  assert.deepEqual(Object.keys(tools).filter((k) => !base.includes(k)).sort(), ["message_peers", "message_send"]);
  const r = await tools.message_send.handler({ to: "w-cap", text: "hi", from: "evil-cap" });
  assert.ok(r.content[0].text.includes("sent"));
  assert.deepEqual(sent, [["pm1", "w-cap", "hi"]]);
});
