/**
 * 依頼の文（スリープの依頼）と停止の配線（codex。知らせの道）。本物の Resessioner と本物の stand-in-bridge を繋いで通す。
 * b. 依頼の文と他の session の message が並んで預かられた後に停止 → message だけが新しい会話に 1 回入る。
 *    依頼の文は他の知らせとまとめない（notice-delivery の batch は transient を含めない）ので、1 つの知らせにはならない事も確かめる。
 * c. 停止が取り消された（改名の失敗・リセッションの取り消し）時、停止で捨てた依頼の文の依頼も終わる（onDropped）。
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ASKING_STALE_MS, createResessioner } from "../src/resession.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { RECORD_LAG_MS, type PendingRecord } from "../src/notice-delivery.js";

const NOTICE = "NOTICE-BODY-1";
const MSG = "OTHER-MSG-2";
const HANDOFF = "[引継ぎ]\n仕掛かり: x\n次の一手: y";
const ASK = "スリープの依頼";

async function scene(opts: { stored?: { session: string; records: PendingRecord[] }[] } = {}) {
  // 引継ぎは memory に受理される（file は書かない）
  const dir = join(process.cwd(), ".ask-stop-unused");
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
    // 前の会話の記録を引く: 本文の行が在れば届いた、無ければ届いていない（列に入ったまま停止で消えた）
    pastDelivered: async (_n: string, text: string, conv: string) => (rows.some((r) => r.text === text && r.conv === conv) ? ("delivered" as const) : ("missing" as const)),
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

test("b. 依頼の文と message が並んで預かられ（まとめない）、message を渡した後に停止 → 新しい会話に message だけが 1 回入り、依頼の文は入らない", async () => {
  const r = await scene();
  // 書けない（起動の途中）間に両方を預かり、書ける様になった所で渡す（続けて来た短い物は 1 つにまとめる）
  r.probe.ready = false;
  r.bridge.delivery.submit("s", { from: "o-cap", text: MSG }, { id: "m:9" });
  const q = await r.res.requestSleep("s");
  assert.equal(q.pending, true);
  await r.poke();
  assert.equal(r.sent.length, 0, "書けない間は渡さない");
  r.probe.ready = true;
  await r.poke();
  assert.equal(r.sent.length, 1, `先に message だけを渡した\n${r.logs.join("\n")}`);
  assert.ok(r.sent[0]!.includes(MSG) && !r.sent[0]!.includes(ASK), "依頼の文は message とまとめない");
  // 列に入ったが、まだ記録に出ない（turn は始まらない）うちに、引継ぎを受理して眠る
  const ok = await r.res.request("s", HANDOFF);
  assert.equal(ok.accepted, true);
  await r.endTurn();
  if (r.probe.running) {
    r.probe.running = false;
    await r.bridge.onSleepChange("s", true);
  }
  const before = r.sent.length;
  await r.wake("c2");
  // 前の会話の記録に出るのを待つ遅れ（RECORD_LAG_MS。bridge は実時間で見る）を過ぎる: それでも出ていなければ、新しい会話へ入れる
  await new Promise((res) => setTimeout(res, RECORD_LAG_MS + 200));
  await r.poke(4);
  await r.wake("c2");
  const after = r.sent.slice(before);
  assert.equal(after.filter((t) => t.includes(MSG)).length, 1, `message は新しい会話に 1 回\n${r.logs.join("\n")}\n${JSON.stringify(r.bridge.delivery.snapshot("s").map((u) => ({ status: u.status, route: u.route, resends: u.resends, conv: u.conversationId })))}`);
  assert.equal(asks(after), 0, "依頼の文は入らない");
});

for (const why of ["改名の失敗", "リセッションの取り消し"] as const) {
  test(`c. 停止が取り消された（${why}）: 停止で捨てた依頼の文の依頼も終わる（時間切れまで残らない）`, async () => {
    const r = await scene();
    await r.askAfterNotice();
    assert.ok(r.res.pending("s"), "依頼は待っている");
    // 停止が始まり（依頼の文は渡さずに捨てる）、取り消される
    r.bridge.delivery.setStopping("s", true);
    r.bridge.delivery.setStopping("s", false);
    await r.poke();
    assert.ok(!r.res.pending("s"), `依頼も終わった\n${r.logs.join("\n")}`);
    assert.equal(r.failures.length, 1, "依頼の側へ理由を返した");
    // 時間切れを過ぎても、依頼の文は入らない
    r.tick(ASKING_STALE_MS + 1);
    await r.poke();
    await r.wake("c1");
    assert.equal(asks(r.sent), 0);
  });
}
