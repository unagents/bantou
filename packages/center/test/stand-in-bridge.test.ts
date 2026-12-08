import assert from "node:assert/strict";
import { test } from "node:test";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeResult, NoticeSession } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { createApprovalNotifier } from "../src/approval-notify.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { testTmp } from "./helpers/test-tmp.js";

const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };
const flush = () => new Promise((r) => setTimeout(r, 15));

/** 偽の broker の client（登録 = connect、解除 = close を数える）。 */
function fakeBroker() {
  const clients = new Map<string, { push: (m: LinkInbound) => void; connects: number; closes: number; sent: [string, string][] }>();
  const factory = (peer: string): LinkClient => {
    const rec = clients.get(peer) ?? { push: () => {}, connects: 0, closes: 0, sent: [] as [string, string][] };
    clients.set(peer, rec);
    return {
      connect: async () => void rec.connects++,
      close: async () => void rec.closes++,
      send: async (to, text) => void rec.sent.push([to, text]),
      listPeers: async () => [
        { id: "1", name: peer },
        { id: "2", name: "other-cap" },
      ],
      onMessage: (h) => ((rec.push = (m) => void h(m)), () => {}),
    };
  };
  return { clients, factory };
}

/** session 1 つ分の偽の codex 側と、実際の gate・delivery・codex の enqueueNotice を組む。 */
function rig(o: { standIn?: boolean; sleeping?: boolean; state?: SessionActivity; firstTurnStarted?: boolean } = {}) {
  const v = { state: o.state ?? ("idle" as SessionActivity), sleeping: o.sleeping ?? false, running: true, exists: true };
  const written: string[] = [];
  const queued: string[] = [];
  const woke: string[] = [];
  const broker = fakeBroker();
  const standInOn = o.standIn ?? true;
  const notice = createCodexEnqueueNotice({
    runQueue: async (args) => (queued.push(args[args.length - 1]), { code: 0 }),
    confirm: async (i) => i.timeoutMs > 0,
    log: () => {},
    timeoutMs: 50,
    sleep: async () => {},
  });
  // 書き換えた理由（この file 全体）: 配送が状態機械になり、道は配送が決めて渡す（route）。渡した物は記録で確かめるまで handed のまま = 次を渡さない。
  // 偽の記録 = 入れた文（queue か端末）を、次の見直しで「記録に在る」と答える。
  const recorded = new Set<string>();
  const enqueue = (name: string, text: string, state: () => SessionActivity, ro?: { route?: "queue" | "terminal" }): Promise<NoticeResult> => {
    const session: NoticeSession = {
      running: v.running && !v.sleeping,
      state,
      firstTurnStarted: o.firstTurnStarted ?? true,
      afterAbort: false,
      write: async (p) => void written.push(...p.steps.map((s) => s.bytes.toString())),
    };
    recorded.add(text);
    return notice({ ...(ro?.route ? { route: ro.route } : {}), conversationId: "c1", text, home, session });
  };
  const gate = createSleepGate({
    clientFactory: broker.factory,
    wake: async (n) => {
      woke.push(n);
      v.sleeping = false;
      await bridge.onSleepChange(n, false);
    },
    deliver: async () => ({ ok: true, to: "x" }),
    deliverAwake: (n, m) => bridge.deliverAwake(n, m),
    isSleeping: () => v.sleeping,
    peerName: (n) => `${n}-cap`,
    log: () => {},
  });
  const bridge = createStandInBridge({
    gate,
    isStandIn: () => standInOn && v.exists,
    isSleeping: () => v.sleeping,
    stateOf: () => v.state,
    enqueue,
    probe: () => ({ running: v.running, afterAbort: false, firstTurnStarted: o.firstTurnStarted ?? true, conversationId: "c1" }),
    alreadyDelivered: async (_n: string, t: string) => recorded.has(t.replace(/^\[resend\] /, "")),
    wake: async (n) => {
      woke.push(n);
      v.sleeping = false;
      await bridge.onSleepChange(n, false);
    },
    log: () => {},
  });
  const peer = "s1-cap";
  const push = (text: string) => broker.clients.get(peer)!.push({ from_name: "o-cap", text });
  return { v, written, queued, woke, broker, gate, bridge, push, peer };
}

test("待機中: 届いた message は端末に貼らず queue で会話に入る（[messenger message from …] の形）", async () => {
  const r = rig();
  await r.bridge.onSleepChange("s1", false);
  r.push("hello");
  await flush();
  assert.deepEqual(r.queued, ["[messenger message from o-cap]\nhello"]);
  assert.deepEqual(r.written, []);
  await r.gate.close();
});

test("作業中は入れず預かり、待機中になった時（onActivity）に入る", async () => {
  const r = rig({ state: "working", firstTurnStarted: false });
  await r.bridge.onSleepChange("s1", false);
  r.push("later");
  await flush();
  assert.deepEqual(r.queued, []);
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  r.bridge.onActivity("s1");
  await flush();
  assert.equal(r.written.length, 0, "作業中の Enter は割り込みになるので書かない");
  r.v.state = "idle";
  r.bridge.onActivity("s1");
  await flush();
  assert.equal(r.written.length, 2, "待機中になって、貼り付けと Enter");
  assert.ok(r.written[0].includes("later"));
  await r.gate.close();
});

test("許可待ち（needs-input）: 端末に何も書かず、queue にも入れない。預かったまま。待機中で入る", async () => {
  const r = rig({ state: "needs-input", firstTurnStarted: false });
  await r.bridge.onSleepChange("s1", false);
  r.push("x");
  await flush();
  assert.deepEqual(r.written, []);
  assert.deepEqual(r.queued, []);
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  r.v.state = "idle";
  r.bridge.onActivity("s1");
  await flush();
  assert.equal(r.written.length, 2);
  await r.gate.close();
});

test("眠っている時: 起こしてから入る。登録は 1 つのまま（connect 1 回・close 0 回）", async () => {
  const r = rig({ sleeping: true });
  r.bridge.onSessionEvent({ reason: "restored", name: "s1" });
  await flush();
  r.push("wakeup");
  await flush();
  assert.deepEqual(r.woke, ["s1"]);
  assert.deepEqual(r.queued, ["[messenger message from o-cap]\nwakeup"]);
  const rec = r.broker.clients.get(r.peer)!;
  assert.equal(rec.connects, 1);
  assert.equal(rec.closes, 0);
  await r.gate.close();
});

test("続けて来た message は 1 件ずつ・順に入る（1 件目が届くまで次を入れない）", async () => {
  const r = rig({ state: "working", firstTurnStarted: false });
  await r.bridge.onSleepChange("s1", false);
  r.push("one");
  r.push("two");
  r.push("three");
  await flush();
  r.v.state = "idle";
  r.bridge.onActivity("s1");
  await flush();
  assert.equal(r.written.length, 2, "短い message は 1 つにまとめて入れる");
  const w = r.written[0];
  assert.ok(w.indexOf("one") < w.indexOf("two") && w.indexOf("two") < w.indexOf("three"));
  r.bridge.onActivity("s1"); // 記録で確かめる（見直し）
  await flush();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 0);
  await r.gate.close();
});

test("登録が二重にならない: 作る・起こす・眠る・center の再起動（restored）を繰り返しても 1 つ。消すと外れる", async () => {
  const r = rig();
  r.bridge.onSessionEvent({ reason: "created", name: "s1" });
  r.bridge.onSessionEvent({ reason: "created", name: "s1" });
  await flush();
  r.v.sleeping = true;
  await r.bridge.onSleepChange("s1", true);
  r.v.sleeping = false;
  await r.bridge.onSleepChange("s1", false);
  r.bridge.onSessionEvent({ reason: "restored", name: "s1" });
  r.bridge.onSessionEvent({ reason: "updated", name: "s1" });
  await flush();
  const rec = r.broker.clients.get(r.peer)!;
  assert.equal(rec.connects, 1);
  assert.equal(rec.closes, 0);
  assert.deepEqual(r.gate.standingIn(), ["s1"]);
  r.v.exists = false;
  r.bridge.onSessionEvent({ reason: "deleted", name: "s1" });
  await flush();
  assert.deepEqual(r.gate.standingIn(), []);
  assert.equal(rec.closes, 1);
  assert.equal(r.bridge.delivery.pendingCount("s1"), 0);
  await r.gate.close();
});

test("改名: 旧い名前の登録は外れ、新しい名前で 1 つ置かれる", async () => {
  const r = rig();
  await r.bridge.onSleepChange("s1", false);
  await r.bridge.onRenamed("s1", "s2");
  assert.deepEqual(r.gate.standingIn(), ["s2"]);
  assert.equal(r.broker.clients.get("s1-cap")!.closes, 1);
  assert.equal(r.broker.clients.get("s2-cap")!.connects, 1);
  await r.gate.close();
});

test("message_send の送り手は身代わりの登録名（<session>-cap）。peers は自分を除く", async () => {
  const r = rig();
  await r.bridge.onSleepChange("s1", false);
  await r.gate.send("s1", "w-cap", "report");
  assert.deepEqual(r.broker.clients.get(r.peer)!.sent, [["w-cap", "report"]]);
  assert.deepEqual((await r.gate.peers("s1")).map((p) => p.name), ["other-cap"]);
  await assert.rejects(r.gate.send("none", "x", "y"));
  await r.gate.close();
});

test("claude の session（stand-in でない）: 起きている間は身代わりを置かず、眠ると置く。notify は貼る道へ譲る。poke しない", async () => {
  const r = rig({ standIn: false });
  r.bridge.onSessionEvent({ reason: "created", name: "s1" });
  await r.bridge.onSleepChange("s1", false);
  assert.deepEqual(r.gate.standingIn(), []);
  await r.bridge.onSleepChange("s1", true);
  assert.deepEqual(r.gate.standingIn(), ["s1"]);
  assert.equal(r.bridge.notify("s1", "t"), false);
  r.bridge.onActivity("s1");
  await r.bridge.onSleepChange("s1", false);
  assert.deepEqual(r.gate.standingIn(), []);
  assert.deepEqual(r.queued, []);
  await r.gate.close();
});

test("承認の知らせ直し: stand-in の session は端末に貼らず会話へ（enqueueNotice）。claude は今まで通り貼る", async () => {
  for (const standIn of [true, false]) {
    const r = rig({ standIn });
    await r.bridge.onSleepChange("s1", false);
    const inputs: string[] = [];
    const rec = { id: "a1", session: "s1", status: "approved" as const };
    const n = createApprovalNotifier({
      approvals: { subscribe: () => () => {}, list: () => [rec], markNotified: async () => {} } as never,
      notify: async () => ({ ok: true }),
      exists: () => true,
      core: { input: (_n, d) => (inputs.push(d.toString()), true) },
      viaNotice: (s, t) => r.bridge.notify(s, t),
      log: () => {},
      submitDelayMs: 1,
    });
    n.onEvents("s1", [{ type: "ready", at: 1, origin: "startup" }], false);
    await flush();
    await flush();
    if (standIn) {
      assert.equal(r.queued.length, 1);
      assert.ok(r.queued[0].includes("approval_get"));
      assert.deepEqual(inputs, []);
    } else {
      assert.equal(r.queued.length, 0);
      assert.ok(inputs.length > 0);
    }
    await r.gate.close();
  }
});

test("書きかけで預かった物は、次の turn の始まり（待機中でない変わり目）で、普段の列から入る。起き直しでも試す", async () => {
  const v = { state: "idle" as SessionActivity, draft: true };
  const queued: string[] = [];
  const notice = createCodexEnqueueNotice({ runQueue: async (a) => (queued.push(a[a.length - 1]), { code: 0 }), confirm: async (i) => i.timeoutMs > 0, log: () => {}, timeoutMs: 50, sleep: async () => {} });
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => v.state,
    probe: () => ({ running: true, afterAbort: v.draft, firstTurnStarted: true, conversationId: "c1" }),
    alreadyDelivered: async (_n: string, t: string) => queued.includes(t),
    enqueue: (_n, text, state, ro) => notice({ ...(ro?.route ? { route: ro.route } : {}), conversationId: "c1", text, home, session: { running: true, state, firstTurnStarted: true, afterAbort: v.draft, hasDraft: () => v.draft, write: async () => assert.fail("端末に書かない") } }),
    log: () => {},
  });
  bridge.notify("s1", "hello");
  await flush();
  assert.equal(bridge.delivery.pendingCount("s1"), 1);
  v.state = "working"; // 次の turn が始まった: 印と書きかけが消える
  v.draft = false;
  bridge.onActivity("s1");
  await flush();
  v.state = "idle"; // turn が終わった: 列に入る
  bridge.onActivity("s1");
  await flush();
  assert.equal(queued.length, 1);
  bridge.onActivity("s1"); // 記録で確かめる
  await flush();
  assert.equal(bridge.delivery.pendingCount("s1"), 0);
});

test("眠る途中に届いて預かった message は、眠り終えた時に起こして渡す。預かりが無ければ起こさない", async () => {
  const r = rig({ state: "working", firstTurnStarted: false });
  await r.bridge.onSleepChange("s1", false);
  r.push("midway"); // 止まる途中: 入れられず預かる
  await flush();
  assert.equal(r.bridge.delivery.pendingCount("s1"), 1);
  r.v.state = "idle";
  r.v.sleeping = true;
  await r.bridge.onSleepChange("s1", true);
  await flush();
  assert.deepEqual(r.woke, ["s1"]);
  const quiet = rig();
  await quiet.bridge.onSleepChange("s1", false);
  quiet.v.sleeping = true;
  await quiet.bridge.onSleepChange("s1", true);
  await flush();
  assert.deepEqual(quiet.woke, []);
  await r.gate.close();
  await quiet.gate.close();
});

test("7: 預かった message は状態 dir に 0600 の file で残り、center の再起動の後に 1 回だけ渡り、渡せたら消える。session を消しても消える", async () => {
  const { mkdtempSync, readdirSync, statSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { createNoticeStore } = await import("../src/notice-store.js");
  const dir = mkdtempSync(join(testTmp(), "tmp-notices-"));
  try {
    const store = createNoticeStore(join(dir, "pending"), () => {});
    const files = (): string[] => readdirSync(join(dir, "pending")).filter((f) => f.endsWith(".json"));
    const mk = (state: SessionActivity, sent: string[]) =>
      createStandInBridge({
        gate: { sync: async () => {}, drop: async () => {} },
        isStandIn: () => true,
        isSleeping: () => false,
        stateOf: () => state,
        enqueue: async (_n, text) => {
          if (state !== "idle") return { queued: false, reason: "working" };
          sent.push(text);
          return { queued: true, delivered: Promise.resolve(false), recheck: async () => false };
        },
        probe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }),
        alreadyDelivered: async (_n: string, t: string) => sent.includes(t),
        sessionNames: () => ["s1", "s2"],
        store,
        log: () => {},
      });
    // 渡せない間（作業中）: 預かって file に残す
    const a = mk("working", []);
    a.deliverAwake("s1", { from_name: "o-cap", text: "keep" });
    await flush();
    assert.equal(files().length, 1);
    assert.equal(statSync(join(dir, "pending", files()[0]!)).mode & 0o777, 0o600);
    // center の再起動: 戻して渡す。渡せたら file が消える。もう 1 度再起動しても渡らない
    const sent: string[] = [];
    const b1 = mk("idle", sent);
    b1.restoreStored();
    await flush();
    assert.deepEqual(sent, ["[messenger message from o-cap]\nkeep"]);
    b1.onActivity("s1"); // 記録で確かめて消す
    await flush();
    assert.equal(files().length, 0);
    const again: string[] = [];
    mk("idle", again).restoreStored();
    await flush();
    assert.deepEqual(again, []);
    // session を消したら消える
    const b = mk("working", []);
    b.deliverAwake("s2", { from_name: "o-cap", text: "gone" });
    await flush();
    assert.equal(files().length, 1);
    b.onSessionEvent({ reason: "deleted", name: "s2" } as never);
    await flush();
    assert.equal(files().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
