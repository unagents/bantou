// claude を止める時（改名・スリープ・リセッション・center の終了）に、まだ読まれていない message を失わない。
// 偽の broker は「登録を外すと、その id 宛ての未確認の message を消す」を真似る。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSleepGate } from "../src/sleep-gate.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer, type PeerMark } from "../src/server-link.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-cng-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Msg {
  id: number;
  from_name: string;
  text: string;
}

class FakeBroker {
  seq = 0;
  msgSeq = 0;
  regs: { id: string; name: string; registered_at: string }[] = [];
  queues = new Map<string, Msg[]>();
  hang = false;
  register(name: string): string {
    const id = `r${++this.seq}`;
    this.regs.push({ id, name, registered_at: String(this.seq).padStart(6, "0") });
    this.queues.set(id, []);
    return id;
  }
  /** 登録の取り消し・失効: その id 宛ての未確認の message を消す */
  unregister(id: string): void {
    this.regs = this.regs.filter((r) => r.id !== id);
    this.queues.delete(id);
  }
  /** 名前宛て: 一番新しい登録が受ける */
  send(name: string, text: string, from = "peer"): number {
    const r = this.regs.filter((x) => x.name === name).pop();
    assert.ok(r, `no peer ${name}`);
    const m = { id: ++this.msgSeq, from_name: from, text };
    this.queues.get(r.id)!.push(m);
    return m.id;
  }
  mark(name: string): PeerMark {
    const since = this.regs.map((r) => r.registered_at).sort().pop();
    return { exclude: new Set(this.regs.filter((r) => r.name === name).map((r) => r.id)), ...(since ? { since } : {}) };
  }
  notify(name: string, text: string, mark?: PeerMark): { ok: boolean; reason?: string } {
    const r = this.regs.filter((x) => x.name === name && !mark?.exclude.has(x.id) && (mark?.since === undefined || x.registered_at >= mark.since)).pop();
    if (!r) return { ok: false, reason: "no peer" };
    this.queues.get(r.id)!.push({ id: ++this.msgSeq, from_name: "center", text });
    return { ok: true };
  }
  /** check_messages（読んで確認する） */
  check(id: string): Msg[] {
    const q = this.queues.get(id) ?? [];
    this.queues.set(id, []);
    return q;
  }
  async post(path: string, body: unknown): Promise<unknown> {
    if (this.hang) return new Promise(() => {});
    assert.ok(path === "/poll-messages" || path === "/get-buffered-messages");
    const id = (body as { id: string }).id;
    return { messages: path === "/poll-messages" ? [...(this.queues.get(id) ?? [])] : [] };
  }
}

function rig(dir: string, broker: FakeBroker, o: { sleeping?: () => boolean; onWake?: (n: string) => void } = {}) {
  const centerClient: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async () => ({}),
    onMessage: () => () => {},
    listPeers: async () => [{ id: "center", name: "bantou-center-0123456789" }, ...broker.regs] as LinkPeer[],
    peer: { id: "center" },
  };
  const logs: string[] = [];
  const link = createServerLink({ name: "bantou-center-0123456789", log: (m) => logs.push(m), clientFactory: () => centerClient, brokerPost: (p, b) => broker.post(p, b) });
  const woken: string[] = [];
  const standIns: { name: string; push: (m: LinkInbound) => void }[] = [];
  const gate = createSleepGate({
    clientFactory: (peerName) => {
      let h: ((m: LinkInbound) => void | Promise<void>) | null = null;
      let id = "";
      const c: LinkClient = {
        connect: async () => {
          id = broker.register(peerName);
        },
        close: async () => broker.unregister(id),
        send: async () => ({}),
        onMessage: (f) => ((h = f), () => {}),
        peer: { id: "stand-in" },
      };
      standIns.push({ name: peerName, push: (m) => void h?.(m) });
      return c;
    },
    wake: async (n) => {
      woken.push(n);
      o.onWake?.(n);
    },
    deliver: async (n, text, mark) => broker.notify(`${n}-cap`, text, mark),
    peerMark: async (n) => broker.mark(`${n}-cap`),
    isSleeping: o.sleeping ?? (() => false),
    peerName: (n) => `${n}-cap`,
    store: createNoticeStore(dir, () => {}),
    sessionNames: () => ["A", "B"],
    log: (m) => logs.push(m),
    deliverIntervalMs: 5,
  });
  return { link, gate, woken, logs, standIns };
}
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const held = (dir: string): number => files(dir).reduce((n, f) => n + (JSON.parse(readFileSync(join(dir, f), "utf8")) as { records: unknown[] }).records.length, 0);
const texts = (ms: Msg[]): string[] => ms.map((m) => m.text);

test("1 改名: 引き取った未読は、A の登録が外れて消えても、新しい名前の B に 1 回届き、file は空（古い登録がしばらく残っても）", async () => {
  const dir = join(work, "1");
  const b = new FakeBroker();
  const { link, gate } = rig(dir, b);
  await link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "hello");
  const taken = await link.takeUnread("A-cap");
  assert.equal(taken.length, 1);
  await gate.adopt("B", taken, { deliver: false });
  const mark = b.mark("B-cap");
  await gate.drop("A", "B");
  void gate.deliverKept("B", taken, mark);
  await wait(20); // 古い登録が残っている間
  b.unregister(a); // A の登録が外れる（未確認は消える）
  const nb = b.register("B-cap");
  await wait(50);
  const got = b.check(nb);
  assert.equal(got.length, 1);
  assert.match(got[0].text, /hello/);
  assert.equal(held(dir), 0);
  await link.close();
});

test("2 スリープ: 引き取った未読は、身代わりを置いた後、起こして起きた claude に 1 回届く（眠りと起床を繰り返さない）", async () => {
  const dir = join(work, "2");
  const b = new FakeBroker();
  let sleeping = true;
  let woke = "";
  const r = rig(dir, b, { sleeping: () => sleeping, onWake: () => ((sleeping = false), (woke = b.register("A-cap"))) });
  await r.link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "zzz");
  const taken = await r.link.takeUnread("A-cap");
  await r.gate.adopt("A", taken, { deliver: false });
  b.unregister(a); // 止めた
  await r.gate.sync("A", true); // 身代わり
  await r.gate.deliverKept("A", taken);
  await wait(80);
  assert.deepEqual(r.woken, ["A"]);
  const got = b.check(woke);
  assert.equal(got.length, 1);
  assert.match(got[0].text, /zzz/);
  assert.equal(held(dir), 0);
  await r.gate.close();
  await r.link.close();
});

test("3 リセッション: 同じ名前の古い登録が残る間も、古い登録へは送らず、新しい claude に 1 回届く", async () => {
  const dir = join(work, "3");
  const b = new FakeBroker();
  const { link, gate } = rig(dir, b);
  await link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "fresh");
  const taken = await link.takeUnread("A-cap");
  await gate.adopt("A", taken, { deliver: false });
  const mark = b.mark("A-cap"); // 止める前に控える（daemon の takeUnread）
  void gate.deliverKept("A", taken, mark);
  await wait(30);
  assert.equal(b.queues.get(a)!.length, 1, "古い登録へは渡していない（元の 1 件だけ）");
  b.unregister(a);
  const na = b.register("A-cap");
  await wait(50);
  assert.deepEqual(texts(b.check(na)).length, 1);
  assert.equal(held(dir), 0);
  await link.close();
});

test("3' 対照: 印なしで渡すと、残っている古い登録が受け、登録と一緒に消える（mark が要る理由）", async () => {
  const dir = join(work, "3c");
  const b = new FakeBroker();
  const { link, gate } = rig(dir, b);
  await link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "fresh");
  const taken = await link.takeUnread("A-cap");
  await gate.adopt("A", taken, { deliver: false });
  await gate.deliverKept("A", taken);
  await wait(30);
  b.unregister(a);
  const na = b.register("A-cap");
  await wait(30);
  assert.equal(b.check(na).length, 0);
  await link.close();
});

test("4 center の終了: file に残した未読を、次の center が同じ state で起動して 1 回渡す", async () => {
  const dir = join(work, "4");
  const b = new FakeBroker();
  const r1 = rig(dir, b);
  await r1.link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "bye");
  await r1.gate.adopt("A", await r1.link.takeUnread("A-cap", 1_000), { deliver: false });
  await r1.gate.close();
  await r1.link.close();
  b.unregister(a);
  assert.equal(held(dir), 1);
  const r2 = rig(dir, b, { sleeping: () => false });
  const nb = b.register("A-cap");
  await r2.gate.restoreStored();
  await wait(80);
  const got = b.check(nb);
  assert.equal(got.length, 1);
  assert.match(got[0].text, /bye/);
  assert.equal(held(dir), 0);
  await r2.gate.close();
});

test("6 停止の失敗: 引き取りは確認しないので A が check_messages で読め、unadopt の後は center は渡さない", async () => {
  const dir = join(work, "6");
  const b = new FakeBroker();
  const { link, gate } = rig(dir, b);
  await link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "keep");
  const taken = await link.takeUnread("A-cap");
  await gate.adopt("A", taken, { deliver: false });
  gate.unadopt("A", taken); // supervisor.stop が投げた
  assert.equal(held(dir), 0);
  assert.deepEqual(texts(b.check(a)), ["keep"]);
  await gate.deliverKept("A", taken);
  await wait(30);
  assert.equal(b.check(a).length, 0);
  await link.close();
});

test("7 broker が応えない時も、引き取りは上限の時間で空を返す", async () => {
  const b = new FakeBroker();
  const { link } = rig(join(work, "7"), b);
  await link.connectKeeping();
  b.register("A-cap");
  b.hang = true;
  const t0 = Date.now();
  assert.deepEqual(await link.takeUnread("A-cap", 100), []);
  assert.ok(Date.now() - t0 < 1_000);
  await link.close();
});

test("同じ名前の登録が複数あれば全部から引き取り、id で重複を除く。center 自身の登録は読まない", async () => {
  const b = new FakeBroker();
  const { link } = rig(join(work, "dup"), b);
  await link.connectKeeping();
  b.register("A-cap");
  b.send("A-cap", "one");
  b.register("A-cap");
  b.send("A-cap", "two");
  b.register("other-cap");
  b.send("other-cap", "x");
  const taken = await link.takeUnread("A-cap");
  assert.deepEqual(taken.map((m) => m.text).sort(), ["one", "two"]);
  await link.close();
});

test("渡している途中で改名すると、新しい名前へ渡す", async () => {
  const dir = join(work, "mv");
  const b = new FakeBroker();
  const { link, gate } = rig(dir, b);
  await link.connectKeeping();
  const a = b.register("A-cap");
  b.send("A-cap", "moving");
  const taken = await link.takeUnread("A-cap");
  await gate.adopt("A", taken, { deliver: false });
  b.unregister(a);
  void gate.deliverKept("A", taken); // A の claude はまだ居ない
  await wait(20);
  await gate.drop("A", "B");
  const nb = b.register("B-cap");
  await wait(50);
  assert.equal(b.check(nb).length, 1);
  assert.equal(held(dir), 0);
  await link.close();
});

// 改名の行き先は、改名の時に渡している途中の物だけが追う。後で同じ名前で作った session 宛ての物を、改名先へ渡さない
async function sleepWakeTo(name: string, setup: (b: FakeBroker, gate: ReturnType<typeof rig>["gate"]) => Promise<void>) {
  const dir = join(work, `rn-${name}-${Math.random().toString(36).slice(2, 8)}`);
  const b = new FakeBroker();
  let sleeping = false;
  const regs: Record<string, string> = {};
  const r = rig(dir, b, { sleeping: () => sleeping, onWake: (n) => ((sleeping = false), (regs[n] = b.register(`${n}-cap`))) });
  await r.link.connectKeeping();
  await setup(b, r.gate);
  const other = b.register("B-cap"); // 改名先の claude
  sleeping = true;
  await r.gate.sync(name, true); // 同じ名前の新しい session が眠る（未読なし）
  await wait(10);
  const si = r.standIns.filter((x) => x.name === `${name}-cap`).pop();
  assert.ok(si);
  si.push({ from_name: "x", text: "for-new" } as LinkInbound); // 身代わりが受ける
  await wait(80);
  const toNew = regs[name] ? b.check(regs[name]) : [];
  const toOther = b.check(other);
  await r.gate.close();
  await r.link.close();
  return { toNew: texts(toNew), toOther: texts(toOther) };
}

test("改名 → 旧名で新しい session を作る → その session 宛ての message は、改名先でなく新しい session に届く", async () => {
  const got = await sleepWakeTo("A", async (_b, gate) => {
    await gate.drop("A", "B");
  });
  assert.equal(got.toOther.length, 0);
  assert.equal(got.toNew.length, 1);
  assert.match(got.toNew[0], /for-new/);
});

test("A → B → A と名前を戻した後も、A 宛ては A に届く", async () => {
  const got = await sleepWakeTo("A", async (_b, gate) => {
    await gate.drop("A", "B");
    await gate.drop("B", "A");
  });
  assert.equal(got.toOther.length, 0);
  assert.equal(got.toNew.length, 1);
});

test("改名先 B を消して、旧名 A を作り直しても、A 宛ては A に届く（消した B へ回さない）", async () => {
  const got = await sleepWakeTo("A", async (_b, gate) => {
    await gate.drop("A", "B");
    await gate.drop("B");
  });
  assert.equal(got.toOther.length, 0);
  assert.equal(got.toNew.length, 1);
});
