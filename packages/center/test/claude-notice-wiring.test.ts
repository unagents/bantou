// 通しの test: center の本物の操作（改名・リセッション・スリープ・center の終了と起動し直し）から入り、
// sessions.ts と daemon.ts の配線（unread-handoff）を通って、止めた claude の未読が次の claude に 1 回だけ届く事を見る。
// 偽の broker は「登録を外すと、その登録宛ての未確認の message を消す」。偽の claude は start で登録し、stop で（遅れて）外す。
// 配線の部品が無い版（7ac5db9）でも読み込めるよう、部品は動的に読む（無ければ配線しない = 前の版と同じ動き。結果は「届かない」で落ちる）。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer, type PeerMark } from "../src/server-link.js";
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-cnw-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wiring: any = await import("../src/unread-handoff.js" as string).catch(() => null);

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
  handlers = new Map<string, (m: LinkInbound) => void>();
  register(name: string, h?: (m: LinkInbound) => void): string {
    const id = `r${++this.seq}`;
    this.regs.push({ id, name, registered_at: String(this.seq).padStart(6, "0") });
    this.queues.set(id, []);
    if (h) this.handlers.set(id, h);
    return id;
  }
  unregister(id: string): void {
    this.regs = this.regs.filter((r) => r.id !== id);
    this.queues.delete(id);
    this.handlers.delete(id);
  }
  private put(id: string, m: Msg): void {
    const h = this.handlers.get(id);
    if (h) h({ from_name: m.from_name, text: m.text, id: m.id } as LinkInbound);
    else this.queues.get(id)!.push(m);
  }
  /** 名前宛て: 一番新しい登録が受ける */
  send(name: string, text: string, from = "peer"): void {
    const r = this.regs.filter((x) => x.name === name).pop();
    assert.ok(r, `no peer ${name}`);
    this.put(r.id, { id: ++this.msgSeq, from_name: from, text });
  }
  notify(name: string, text: string, mark?: PeerMark): { ok: boolean; reason?: string } {
    const r = this.regs.filter((x) => x.name === name && !mark?.exclude.has(x.id) && (mark?.since === undefined || x.registered_at >= mark.since)).pop();
    if (!r) return { ok: false, reason: "no peer" };
    this.put(r.id, { id: ++this.msgSeq, from_name: "center", text });
    return { ok: true };
  }
  check(id: string | undefined): string[] {
    if (!id) return [];
    const q = this.queues.get(id) ?? [];
    this.queues.set(id, []);
    return q.map((m) => m.text);
  }
  async post(path: string, body: unknown): Promise<unknown> {
    const id = (body as { id: string }).id;
    return { messages: path === "/poll-messages" ? [...(this.queues.get(id) ?? [])] : [] };
  }
}

/** 偽の claude: start で `<name>-cap` を登録し、stop・remove で外す（lingerMs の間は古い登録が残る）。 */
function fakeClaude(broker: FakeBroker, lingerMs: number) {
  const map = new Map<string, RcStatus>();
  const reg = new Map<string, string>();
  /** 今までに登録した claude（名前ごと。後の物ほど新しい） */
  const all: { name: string; id: string }[] = [];
  const mk = (name: string, path: string): RcStatus =>
    ({ project: name, path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const down = (n: string) => {
    const id = reg.get(n);
    reg.delete(n);
    if (id) {
      if (lingerMs > 0) setTimeout(() => broker.unregister(id), lingerMs);
      else broker.unregister(id);
    }
  };
  let starts = 0;
  const sup = {
    add: (p: { name: string; path: string }) => void map.set(p.name, mk(p.name, p.path)),
    remove: async (n: string) => {
      down(n);
      map.delete(n);
    },
    start: async (n: string) => {
      const s = map.get(n)!;
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = `t${++starts}`;
      s.startSeq = (s.startSeq ?? 0) + 1;
      const id = broker.register(`${n}-cap`);
      reg.set(n, id);
      all.push({ name: n, id });
      return { ...s };
    },
    stop: async (n: string) => {
      down(n);
      const s = map.get(n)!;
      s.state = "stopped";
      s.pid = null;
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, current: (n: string) => reg.get(n), all };
}

const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const held = (dir: string): number => files(dir).reduce((n, f) => n + (JSON.parse(readFileSync(join(dir, f), "utf8")) as { records: unknown[] }).records.length, 0);

/** center 1 つ分（daemon.ts と同じ配線）。state は dir に置く（起動し直しは同じ dir で作り直す）。 */
function center(dir: string, broker: FakeBroker, claude: ReturnType<typeof fakeClaude>) {
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
  const centerClient: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async () => ({}),
    onMessage: () => () => {},
    listPeers: async () => [{ id: "center", name: "bantou-center-test" }, ...broker.regs] as LinkPeer[],
    peer: { id: "center" },
  };
  const log = () => {};
  const link = createServerLink({ name: "bantou-center-test", log, clientFactory: () => centerClient, brokerPost: (p: string, b: unknown) => broker.post(p, b) } as Parameters<typeof createServerLink>[0]);
  const store = join(dir, "pending-sleep-messages");
  // eslint-disable-next-line prefer-const
  let mgr: ReturnType<typeof createSessionManager>;
  const gate = createSleepGate({
    clientFactory: (peerName) => {
      let h: ((m: LinkInbound) => void | Promise<void>) | null = null;
      let id = "";
      const c: LinkClient = {
        connect: async () => void (id = broker.register(peerName, (m) => void h?.(m))),
        close: async () => broker.unregister(id),
        send: async () => ({}),
        onMessage: (f) => ((h = f), () => {}),
        peer: { id: "stand-in" },
      };
      return c;
    },
    wake: async (n) => void (await mgr.wake(n)),
    deliver: async (n, text, mark) => broker.notify(`${n}-cap`, text, mark),
    peerMark: (n) => link.peerMarkOf(`${n}-cap`),
    isSleeping: (n) => mgr.list().some((s) => s.name === n && s.sleeping),
    peerName: (n) => `${n}-cap`,
    store: createNoticeStore(store, log),
    sessionNames: () => mgr.list().map((s) => s.name),
    log,
    deliverIntervalMs: 5,
  });
  const handoff = wiring ? wiring.createUnreadHandoff({ link, gate: () => gate, peerName: (n: string) => `${n}-cap` }) : null;
  mgr = createSessionManager({
    config,
    supervisor: claude.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    log,
    waitMs: 0,
    events: createEventHub(),
    onSleepChange: (n, s) => gate.sync(n, s),
    onRenamed: async (from, to) => void (await gate.drop(from, to)),
    peerPresent: (n) => link.hasPeer(`${n}-cap`),
    peerGonePollMs: 5,
    peerGoneTimeoutMs: 400,
    ...(handoff ? { prepareTake: handoff.prepareTake, takeUnread: handoff.takeUnread, deliverKept: handoff.deliverKept, undoTaken: handoff.undoTaken } : {}),
  } as Parameters<typeof createSessionManager>[0]);
  return {
    mgr,
    gate,
    link,
    store,
    /** daemon の終了と同じ順: 起きている session の未読を file に残してから claude を止める */
    async shutdown() {
      if (handoff) await handoff.keepOnClose(mgr.list().filter((x) => !x.sleeping).map((x) => x.name));
      for (const s of mgr.list()) await claude.sup.stop(s.name).catch(() => {});
      await gate.close();
      await link.close();
    },
  };
}

for (const linger of [0, 40]) {
  const tag = linger > 0 ? `（古い登録が停止の後 ${linger} ms 残る）` : "";
  const setup = async (name: string) => {
    const dir = mkdtempSync(join(work, `${name}-`));
    const broker = new FakeBroker();
    const claude = fakeClaude(broker, linger);
    const c = center(dir, broker, claude);
    await c.link.connectKeeping();
    await c.mgr.create({ name: "a1", path: join(dir, "a1") });
    broker.send("a1-cap", "unread-1");
    return { dir, broker, claude, c };
  };

  test(`改名: 未読 1 件が新しい名前の claude に 1 回届き、file は空${tag}`, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
    const { broker, claude, c } = await setup("rename");
    await c.mgr.update({ name: "a1", newName: "b1" });
    await wait(150 + linger);
    const got = broker.check(claude.current("b1"));
    assert.equal(got.filter((t) => t.includes("unread-1")).length, 1, `got=${JSON.stringify(got)}`);
    assert.equal(held(c.store), 0);
    await c.shutdown();
  });

  test(`リセッション: 未読 1 件が新しい claude に 1 回届き、file は空${tag}`, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
    const { broker, claude, c } = await setup("fresh");
    await c.mgr.restartFresh("a1");
    await wait(150 + linger);
    const got = broker.check(claude.current("a1"));
    assert.equal(got.filter((t) => t.includes("unread-1")).length, 1, `got=${JSON.stringify(got)}`);
    assert.equal(held(c.store), 0);
    await c.shutdown();
  });

  test(`スリープ: 未読 1 件で起こし、起きた claude に 1 回届き、file は空（眠りと起床を繰り返さない）${tag}`, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
    const { broker, claude, c } = await setup("sleep");
    await c.mgr.sleep("a1");
    await wait(200 + linger);
    const got = broker.check(claude.current("a1"));
    assert.equal(got.filter((t) => t.includes("unread-1")).length, 1, `got=${JSON.stringify(got)}`);
    assert.equal(held(c.store), 0);
    // 起きた後は眠りに戻らず、起こし直しもしない（起動は create と起床の 2 回だけ）
    assert.equal(claude.all.filter((x) => x.name === "a1").length, 2);
    assert.equal(c.mgr.list().find((s) => s.name === "a1")?.sleeping, false);
    await c.shutdown();
  });

  test(`center の終了と起動し直し: 未読 1 件が次の center の claude に 1 回届き、file は空${tag}`, { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
    const { dir, broker, claude, c } = await setup("restart");
    await c.shutdown();
    await wait(linger + 10);
    const c2 = center(dir, broker, claude);
    await c2.link.connectKeeping();
    await c2.mgr.restore();
    await c2.gate.restoreStored();
    await wait(150);
    const got = broker.check(claude.current("a1"));
    assert.equal(got.filter((t) => t.includes("unread-1")).length, 1, `got=${JSON.stringify(got)}`);
    assert.equal(held(c2.store), 0);
    await c2.shutdown();
  });
}

test("改名: 引き取りの後、古い登録が残る間に古い名前へ届いた物も、新しい名前の claude に 1 回届く。改名は古い登録が消えるのを待たない", { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
  const dir = mkdtempSync(join(work, "late-"));
  const broker = new FakeBroker();
  const claude = fakeClaude(broker, 80);
  const c = center(dir, broker, claude);
  await c.link.connectKeeping();
  await c.mgr.create({ name: "a1", path: join(dir, "a1") });
  broker.send("a1-cap", "unread-1");
  const t0 = Date.now();
  await c.mgr.update({ name: "a1", newName: "b1" });
  assert.ok(Date.now() - t0 < 80, "改名が古い登録の消えるのを待った");
  broker.send("a1-cap", "late-1"); // まだ残る古い登録が受ける
  await wait(300);
  const got = broker.check(claude.current("b1"));
  assert.equal(got.filter((t) => t.includes("unread-1")).length, 1, `got=${JSON.stringify(got)}`);
  assert.equal(got.filter((t) => t.includes("late-1")).length, 1, `got=${JSON.stringify(got)}`);
  assert.equal(held(c.store), 0);
  await c.shutdown();
});

test("改名の直後に旧名で作った session の登録からは引き取らない（その session 宛ての物は、その session が受ける）", { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
  const dir = mkdtempSync(join(work, "reuse-"));
  const broker = new FakeBroker();
  const claude = fakeClaude(broker, 80);
  const c = center(dir, broker, claude);
  await c.link.connectKeeping();
  await c.mgr.create({ name: "a1", path: join(dir, "a1") });
  await c.mgr.update({ name: "a1", newName: "b1" });
  await c.mgr.create({ name: "a1", path: join(dir, "a1new") });
  const fresh = claude.current("a1");
  broker.send("a1-cap", "for-new-a1"); // 一番新しい a1-cap（新しい session）が受ける
  await wait(300);
  assert.deepEqual(broker.check(claude.current("b1")).filter((t) => t.includes("for-new-a1")), []);
  assert.deepEqual(broker.check(fresh), ["for-new-a1"]);
  await c.shutdown();
});
