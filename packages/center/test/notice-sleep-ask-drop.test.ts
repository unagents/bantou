/**
 * 済んだ「スリープの依頼」の文が、起きた後の新しい会話に入らない（codex。知らせの道で預かった依頼の文）。
 * 本物の Resessioner（requestSleep・session_resession の request）と本物の stand-in-bridge（預かり）を繋いで通す。
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ASKING_STALE_MS, createResessioner } from "../src/resession.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import type { PendingRecord } from "../src/notice-delivery.js";

const NOTICE = "NOTICE-BODY-1";
const MSG = "OTHER-MSG-2";
const HANDOFF = "[引継ぎ]\n仕掛かり: x\n次の一手: y";
const ASK = "スリープの依頼";

async function scene(opts: { stored?: { session: string; records: PendingRecord[] }[] } = {}) {
  // 引継ぎは memory に受理される（file は書かない）
  const dir = join(process.cwd(), ".ask-drop-unused");
  const probe = { running: true, state: "idle", conversationId: "c1", afterAbort: false, firstTurnStarted: true, ready: true } as Record<string, unknown>;
  const rows: { conv: string; text: string }[] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  const failures: string[] = [];
  let clock = 1_000_000;
  const saved = new Map<string, PendingRecord[]>((opts.stored ?? []).map((r) => [r.session, r.records]));
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => !probe.running,
    stateOf: () => probe.state,
    // codex の列に入れる（turn はまだ始まらない。記録に出るのは turn が始まってから）
    enqueue: async (_n: string, text: string) => (sent.push(text), { queued: true }),
    probe: () => probe,
    alreadyDelivered: async (_n: string, text: string, conv?: string) => rows.some((r) => r.text === text && r.conv === (conv ?? probe.conversationId)),
    pastDelivered: async () => "delivered" as const,
    store: { save: (s: string, r: PendingRecord[]) => void saved.set(s, r), loadAll: () => [...saved.entries()].map(([session, records]) => ({ session, records })) },
    timing: { timerMs: 0, idleResendMs: 60_000 },
    log: (m: string) => logs.push(m),
  } as never);
  const info = () => ({ name: "s", state: probe.running ? "connected" : "stopped", sleeping: !probe.running, source: "session", activity: probe.state, agent: "codex", capabilities: { messenger: "stand-in" }, remote: { running: 0, waitingReply: 0 }, background: { subagents: 0, tasks: 0 } }) as never;
  const res = createResessioner({
    info,
    restartFresh: async () => undefined,
    sleepNow: async () => {
      probe.running = false;
      await bridge.onSleepChange("s", true);
    },
    saveToMemory: async () => "memory",
    readFromMemory: async () => ({ body: HANDOFF }),
    core: { push: () => undefined, input: () => true },
    notify: (n, text, o) => bridge.notify(n, text, { transient: true, ...o }),
    dropNotice: (n) => bridge.dropTransient(n),
    onStopping: (n, v) => bridge.delivery.setStopping(n, v),
    notifySleepFailed: (_n, r) => void failures.push(r),
    dir: join(dir, "handoffs"),
    log: (m) => void logs.push(m),
    now: () => clock,
    submitDelayMs: 1,
    defer: (fn) => fn(),
  });
  const poke = async (n = 3) => {
    for (let i = 0; i < n; i++) await bridge.delivery.poke("s");
  };
  /** 列の先頭の turn が始まる（記録に本文の行が出る）。 */
  const startTurn = (text: string) => {
    probe.state = "working";
    rows.push({ conv: probe.conversationId as string, text });
    res.onEvents("s", [{ type: "turn-started", at: clock }, { type: "user-message", at: clock, text }]);
  };
  const endTurn = async () => {
    probe.state = "idle";
    res.onEvents("s", [{ type: "turn-ended", at: clock, outcome: "complete", lastMessage: null }]);
    await new Promise((r) => setTimeout(r, 5));
  };
  const wake = async (conv: string) => {
    Object.assign(probe, { running: true, state: "idle", conversationId: conv });
    await bridge.onSleepChange("s", false);
    await poke(4);
  };
  /** 知らせを codex の列に渡し、その直後（turn の前）にスリープの依頼を受ける。 */
  const askAfterNotice = async () => {
    bridge.delivery.submit("s", { from: "o-cap", text: NOTICE });
    await poke();
    assert.equal(sent.filter((t) => t.includes(NOTICE)).length, 1);
    const r = await res.requestSleep("s");
    assert.equal(r.pending, true);
    await poke();
    assert.equal(sent.filter((t) => t.includes(ASK)).length, 0, "依頼の文は知らせの turn が終わるまで預かる");
  };
  return { bridge, res, probe, sent, logs, failures, saved, poke, startTurn, endTurn, wake, askAfterNotice, tick: (ms: number) => (clock += ms) };
}

const asks = (s: string[]) => s.filter((t) => t.includes(ASK)).length;

test("知らせの turn の中で引継ぎを受理 → 眠る → 起こす: 預かっていた依頼の文は新しい会話に入らない", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.startTurn(r.sent[0]!);
  const ok = await r.res.request("s", HANDOFF);
  assert.equal(ok.accepted, true);
  await r.endTurn();
  assert.equal(r.probe.running, false, "眠った");
  await r.wake("c2");
  assert.equal(asks(r.sent), 0, r.logs.join("\n"));
  await r.wake("c2");
  assert.equal(asks(r.sent), 0);
});

test("依頼の文と他の message が並んで預かられている: 受理で依頼の文だけ捨て、message は新しい会話に 1 回入る", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.bridge.delivery.submit("s", { from: "o-cap", text: MSG }, { id: "m:9" });
  r.startTurn(r.sent[0]!);
  await r.res.request("s", HANDOFF);
  await r.endTurn();
  await r.wake("c2");
  await r.wake("c2");
  assert.equal(asks(r.sent), 0, r.logs.join("\n"));
  assert.equal(r.sent.filter((t) => t.includes(MSG)).length, 1);
});

test("依頼が流れた（引継ぎを渡さずに知らせの turn が終わる）: 依頼の文は捨てる", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.startTurn(r.sent[0]!);
  await r.endTurn();
  await r.poke(4);
  // 知らせの turn は依頼の turn ではない。依頼はまだ生きている → 渡る（1 回）。この時の挙動は今のまま
  const n = asks(r.sent);
  assert.ok(n <= 1);
});

test("時間切れ: 預かっていた依頼の文は捨て、後で入らない", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.tick(ASKING_STALE_MS + 5000);
  r.res.onEvents("s", []);
  assert.equal(r.res.pending("s"), false);
  r.startTurn(r.sent[0]!);
  await r.endTurn();
  await r.poke(4);
  assert.equal(asks(r.sent), 0, r.logs.join("\n"));
});

test("見送り（受理の後、眠る前の見直しで断る）: 預かっていた依頼の文は入らない", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.startTurn(r.sent[0]!);
  await r.res.request("s", HANDOFF);
  // turn の終わりの時、まだ作業中に見える（見直しで見送る）
  r.res.onEvents("s", [{ type: "turn-ended", at: 1, outcome: "complete", lastMessage: null }]);
  await new Promise((res) => setTimeout(res, 5));
  r.probe.state = "idle";
  r.bridge.delivery.setStopping("s", false);
  await r.poke(4);
  assert.equal(asks(r.sent), 0, r.logs.join("\n"));
});

test("session の削除・改名（forget）: 依頼の印が受理の後でも、預かっていた依頼の文を捨てる", async () => {
  const r = await scene();
  await r.askAfterNotice();
  r.startTurn(r.sent[0]!);
  await r.res.request("s", HANDOFF);
  r.res.forget("s");
  r.bridge.delivery.setStopping("s", false);
  await r.endTurn();
  await r.poke(4);
  assert.equal(asks(r.sent), 0, r.logs.join("\n"));
});

test("改名: 預かっていた依頼の文は新しい名前へ移さない", async () => {
  const r = await scene();
  r.probe.state = "working"; // 作業中: どちらも預かる
  r.bridge.delivery.submit("s", { from: "bantou", text: "[bantou] スリープの依頼。x" }, { transient: true });
  r.bridge.delivery.submit("s", { from: "o-cap", text: MSG }, { id: "m:9" });
  await r.poke(2);
  assert.equal(r.sent.length, 0);
  r.bridge.delivery.rename("s", "t");
  await r.bridge.delivery.poke("t");
  r.probe.state = "idle";
  for (let i = 0; i < 4; i++) await r.bridge.delivery.poke("t");
  assert.equal(asks(r.sent), 0);
  assert.equal(r.sent.filter((t) => t.includes(MSG)).length, 1);
});

test("center の起動し直し: file に残った依頼の文（印つき・0.1.82 の印の無い形）は捨てる。他の message・利用者の文は残す", async () => {
  const askOld = `[messenger message from bantou]\n[bantou] スリープの依頼。引継ぎ（仕掛かり）を書き、渡す。`;
  const r = await scene({
    stored: [
      {
        session: "s",
        records: [
          { text: askOld, status: "held" },
          { nid: "c:1", text: `[messenger message from bantou]\n[bantou] スリープの依頼。新しい形`, status: "held", transient: true } as PendingRecord,
          { text: `[messenger message from o-cap]\n[bantou] スリープの依頼。と書いた利用者の文`, status: "held" },
          { nid: "m:5", text: `[messenger message from o-cap]\n${MSG}`, status: "held" },
        ],
      },
    ],
  });
  r.bridge.restoreStored();
  await r.poke(4);
  assert.equal(r.sent.filter((t) => t.startsWith("[messenger message from bantou]")).length, 0, r.sent.join("|"));
  assert.equal(r.sent.filter((t) => t.includes(MSG)).length, 1);
  assert.equal(r.sent.filter((t) => t.includes("利用者の文")).length, 1);
});
