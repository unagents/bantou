// a: リセッションで停止は成功し、新しい claude の起動が失敗 → 利用者の「起動」（rc_start と同じ入口）で起こす → 預かりが 1 回だけ渡り、file が空になる。
// harness は claude-notice-race.test.ts の写し（daemon と同じ配線）。claude-notice-race.test.ts の todo の場面（c.mgr.wake で起こし直す）には触らない。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer, type PeerMark } from "../src/server-link.js";
import { createJsonListStore } from "../src/store.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-nnu-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wiring: any = await import("../src/unread-handoff.js" as string);
const HOST = "host-a";

interface Msg {
  id: number;
  from_name: string;
  text: string;
}

class FakeBroker {
  seq = 0;
  msgSeq = 0;
  regs: { id: string; name: string; registered_at: string; hostname: string; cwd: string }[] = [];
  /** broker の応え: 遅らせる ms・応えない */
  delayMs = 0;
  hang = false;
  posts = 0;
  queues = new Map<string, Msg[]>();
  handlers = new Map<string, (m: LinkInbound) => void>();
  register(name: string, h?: (m: LinkInbound) => void, cwd = "/center"): string {
    const id = `r${++this.seq}`;
    this.regs.push({ id, name, registered_at: String(this.seq).padStart(6, "0"), hostname: HOST, cwd });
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
    this.posts++;
    if (this.hang) return new Promise(() => {});
    if (this.delayMs > 0) await wait(this.delayMs);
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
  /** ready: 起動した claude の準備完了（daemon では agentEvents の ready）。 */
  const ctl = { failStart: false, ready: undefined as ((n: string) => void) | undefined };
  const sup = {
    add: (p: { name: string; path: string }) => void map.set(p.name, mk(p.name, p.path)),
    remove: async (n: string) => {
      down(n);
      map.delete(n);
    },
    start: async (n: string) => {
      if (ctl.failStart) throw new Error("起動に失敗（test）");
      const s = map.get(n)!;
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = `t${++starts}`;
      s.startSeq = (s.startSeq ?? 0) + 1;
      const id = broker.register(`${n}-cap`, undefined, s.path);
      reg.set(n, id);
      all.push({ name: n, id });
      setTimeout(() => ctl.ready?.(n), 0);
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
  return { sup, current: (n: string) => reg.get(n), all, ctl };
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
  // daemon と同じ: claude の準備完了で、預かりが在れば渡す
  claude.ctl.ready = (n) => void gate.onReady(n);
  const handoff = wiring.createUnreadHandoff({
    link,
    gate: () => gate,
    peerName: (n: string) => `${n}-cap`,
    ownerOf: (n: string) => {
      const s = mgr.list().find((x) => x.name === n);
      return s?.path ? { hostname: HOST, cwd: s.path } : undefined;
    },
  });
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
    prepareTake: handoff.prepareTake,
    takeUnread: handoff.takeUnread,
    deliverKept: handoff.deliverKept,
    undoTaken: handoff.undoTaken,
  } as Parameters<typeof createSessionManager>[0]);
  return {
    mgr,
    gate,
    link,
    store,
    handoff,
    /** daemon の終了と同じ順: 起きている session の未読を file に残してから claude を止める */
    async shutdown() {
      await handoff.keepOnClose(mgr.list().filter((x) => !x.sleeping).map((x) => x.name));
      for (const s of mgr.list()) await claude.sup.stop(s.name).catch(() => {});
      await gate.close();
      await link.close();
    },
  };
}

const setup = async (name: string, linger = 0) => {
  const dir = mkdtempSync(join(work, `${name}-`));
  const broker = new FakeBroker();
  const claude = fakeClaude(broker, linger);
  const c = center(dir, broker, claude);
  opened.push(c);
  await c.link.connectKeeping();
  await c.mgr.create({ name: "a1", path: join(dir, "a1") });
  await c.mgr.create({ name: "z1", path: join(dir, "z1") }); // 関係ない session（渡らない事を見る）
  broker.send("a1-cap", "unread-1");
  return { dir, broker, claude, c };
};
/** 今までに起きた claude（名前を問わず）が受けた unread-1 の数と、z1 が受けた数 */
const count = (broker: FakeBroker, claude: ReturnType<typeof fakeClaude>, text = "unread-1") => {
  let all = 0;
  let z = 0;
  for (const x of claude.all) {
    const n = broker.check(x.id).filter((t) => t.includes(text)).length;
    received.set(`${seqOf(broker)}:${x.id}`, (received.get(`${seqOf(broker)}:${x.id}`) ?? 0) + n);
  }
  for (const x of claude.all) {
    all += received.get(`${seqOf(broker)}:${x.id}`) ?? 0;
    if (x.name === "z1") z += received.get(`${seqOf(broker)}:${x.id}`) ?? 0;
  }
  return { all, z };
};
const received = new Map<string, number>();
/** 登録の id（r1, r2…）は broker ごとに振り直すので、test をまたいで数えないよう broker ごとに分ける */
const brokers = new WeakMap<FakeBroker, number>();
let brokerSeq = 0;
const seqOf = (b: FakeBroker): number => brokers.get(b) ?? (brokers.set(b, ++brokerSeq), brokerSeq);
const opened: { shutdown(): Promise<void> }[] = [];
test.afterEach(async () => {
  for (const x of opened.splice(0)) await x.shutdown().catch(() => {});
});

/** 画面の「起動」が呼ぶ center の入口（tools.ts の rc_start）と同じ順: 眠っていれば起こす。そうでなければ止める印を外して起動する。 */
const userStart = async (c: ReturnType<typeof center>, claude: ReturnType<typeof fakeClaude>, name: string) => {
  if (c.mgr.list().some((s) => s.name === name && s.sleeping)) return c.mgr.wake(name);
  c.mgr.markStopping(name, false);
  return claude.sup.start(name, {});
};

test("a: リセッションで停止は成功し、新しい claude の起動が失敗 → 利用者の起動で起こす → 預かりが 1 回だけ渡り、file が空になる", { skip: "E2-3 で消す（端末の道）（知らせの端末への受け渡し。会話の道に未読の知らせの引き継ぎを確かめる test は無い）" }, async () => {
  const { broker, claude, c } = await setup("userstart");
  claude.ctl.failStart = true;
  await c.mgr.restartFresh("a1").catch(() => {});
  await wait(150);
  assert.ok(held(c.store) >= 1, "起動の失敗で file から消えた");
  assert.equal(count(broker, claude).all, 0);
  claude.ctl.failStart = false;
  await userStart(c, claude, "a1");
  await wait(200);
  // 起動を重ねても（準備完了が 2 度来ても）2 度は渡さない
  await userStart(c, claude, "a1");
  await wait(150);
  const n = count(broker, claude);
  assert.equal(n.all, 1, `1 回だけ届かない n=${JSON.stringify(n)} held=${held(c.store)}`);
  assert.equal(n.z, 0);
  assert.equal(held(c.store), 0);
  await c.shutdown();
});
