/** 本物の codex 0.174.0 の事実に合わせた、純粋な状態機械の模型（偽の時計で動く）。 */
import { createNoticeDelivery, NUDGE_TEXT, type NoticeDelivery, type PendingRecord, type Probe } from "../src/notice-delivery.js";
import type { NoticeResult } from "../src/agents/types.js";

export class FakeCodex {
  now = 0;
  running = true;
  firstTurn = false;
  convId: string | undefined;
  convN = 0;
  queues = new Map<string, string[]>();
  records = new Map<string, { text: string; at: number; lo?: true }[]>();
  turn: { text: string; endAt: number } | null = null;
  perm = false;
  select = false;
  afterAbort = false;
  draft = false;
  /** 利用者が最後に打った時刻（draft が真の間）。 */
  draftAt = 0;
  /** 取りやめて入力欄に残った、貼った文（利用者が次に発言する時に、その文の前に付いて送られる）。 */
  leftover: string | null = null;
  /** 次の端末への書き込みを、Enter の前に取りやめた形にする（残った文として入力欄に残る）。 */
  cancelNext = false;
  startAt: number | null = null;
  processed: string[] = [];
  violations: string[] = [];
  changed = false;
  /** 列に入れた後に始まるまでの時間（4〜10 秒） */
  queueDelay = 6000;
  /** 記録に本文が出るまでの時間（20 ms〜1.6 秒） */
  recordDelay = 1000;
  turnMs = 3000;
  /** 次の列・端末への入れ方を失敗させる（fail = 入らない、timeout-ok = 入ったが時間切れ）。 */
  failNext: "fail" | "timeout-ok" | null = null;
  delayFn: (() => number) | null = null;
  startupPending = false;
  ready = true;

  state(): "idle" | "working" | "needs-input" | "unknown" {
    if (!this.running) return "unknown";
    if (this.perm || this.select) return "needs-input";
    return this.turn ? "working" : "idle";
  }
  probe(): Probe {
    return { running: this.running, state: this.state(), ...(this.convId ? { conversationId: this.convId } : {}), afterAbort: this.afterAbort, firstTurnStarted: this.firstTurn, startupPending: this.startupPending, ready: this.ready, leftover: this.leftover !== null };
  }
  private startTurn(text: string): void {
    if (!this.convId) {
      this.convId = `c${++this.convN}`;
      this.records.set(this.convId, []);
      this.queues.set(this.convId, []);
    }
    if (this.delayFn) this.recordDelay = this.delayFn();
    this.firstTurn = true;
    this.afterAbort = false;
    this.draft = false;
    this.leftover = null;
    this.turn = { text, endAt: this.now + this.turnMs };
    this.records.get(this.convId)!.push({ text, at: this.now + this.recordDelay });
    this.processed.push(text);
    this.changed = true;
  }
  step(dt: number): void {
    this.now += dt;
    if (this.turn && !this.perm && this.now >= this.turn.endAt) {
      this.turn = null;
      this.changed = true;
    }
    const q = this.convId ? this.queues.get(this.convId) : undefined;
    if (this.running && this.state() === "idle" && !this.afterAbort && q && q.length > 0) {
      if (this.startAt === null) this.startAt = this.now + this.queueDelay;
      if (this.now >= this.startAt) {
        this.startAt = null;
        this.startTurn(q.shift()!);
      }
    } else this.startAt = null;
  }
  /** 端末へ書く（文 + Enter）。 */
  write(text: string): void {
    const st = this.state();
    if (st !== "idle") this.violations.push(`端末に書いた: state=${st} text=${text.slice(0, 20)}`);
    else if (this.draft) this.violations.push(`書きかけに混ぜた: ${text.slice(0, 20)}`);
    else this.startTurn(text);
  }
  queue(conv: string, text: string): void {
    this.queues.get(conv)!.push(text);
  }
  userAbort(): void {
    if (!this.running || !(this.turn || this.perm)) return;
    this.turn = null;
    this.perm = false;
    this.afterAbort = true;
    this.changed = true;
  }
  permission(): void {
    if (this.running && this.turn && !this.perm) (this.perm = true), (this.changed = true);
  }
  approve(): void {
    if (this.perm && this.turn) (this.perm = false), (this.turn.endAt = this.now + 1000), (this.changed = true);
  }
  askSelect(): void {
    if (this.running && this.state() === "idle") (this.select = true), (this.changed = true);
  }
  dismiss(): void {
    if (this.select) (this.select = false), (this.changed = true);
  }
  type(): void {
    if (this.running && this.state() === "idle") {
      if (!this.draft) this.draftAt = this.now;
      this.draft = true;
    }
  }
  /** 打った文字を消す（残った文が在れば消えない）。 */
  eraseTyped(): void {
    if (this.leftover === null) this.draft = false;
  }
  /** 利用者が入力欄（残った文を含む）を送って発言する。 */
  userSpeak(): void {
    if (!(this.running && this.state() === "idle" && !this.turn)) return;
    if (this.leftover !== null) {
      const lo = this.leftover;
      this.startTurn(`${lo}user`);
      this.records.get(this.convId!)!.at(-1)!.lo = true;
      return;
    }
    this.turn = { text: "user", endAt: this.now + 2000 };
    this.afterAbort = false;
    this.draft = false;
    this.changed = true;
  }
  clearDraft(): void {
    this.draft = false;
  }
  sleep(): void {
    this.running = false;
    this.turn = null;
    this.perm = false;
    this.select = false;
    this.draft = false;
    this.leftover = null;
    this.startAt = null;
    this.changed = true;
  }
  wake(newConv: boolean): void {
    this.running = true;
    this.afterAbort = false;
    if (newConv) {
      this.convId = undefined;
      this.firstTurn = false;
    }
    this.changed = true;
  }
  rows(conv: string | undefined, text: string): number | undefined {
    const id = conv ?? this.convId;
    if (!id) return undefined;
    return (this.records.get(id) ?? []).filter((r) => (r.lo ? r.text.startsWith(text) : r.text === text) && r.at <= this.now).length;
  }
  seen(conv: string | undefined, text: string, since = 0): boolean | undefined {
    const n = this.rows(conv, text);
    return n === undefined ? undefined : n > since;
  }
  count(token: string): number {
    return this.processed.filter((t) => t !== NUDGE_TEXT && t.includes(token)).length;
  }
}

/** 偽の adapter（本物の enqueueNotice と同じ拒否の決まり）。 */
export function fakeEnqueue(c: FakeCodex) {
  return async (_s: string, text: string, o: { route: "queue" | "terminal"; nudge?: boolean }): Promise<NoticeResult> => {
    if (!c.running) return { queued: false, reason: "not-running" };
    const mode = c.failNext;
    c.failNext = null;
    if (mode === "fail") return { queued: false, reason: "queue-exit-1" };
    const done = (): NoticeResult => (mode === "timeout-ok" ? { queued: false, reason: "queue-unknown-124", unknown: true } : { queued: true, delivered: Promise.resolve(false), recheck: async () => false });
    if (o.route === "queue") {
      if (!c.convId || !c.firstTurn || c.afterAbort) return { queued: false, reason: "queue-unavailable" };
      c.queue(c.convId, text);
    } else {
      if (c.state() !== "idle") return { queued: false, reason: c.state() };
      // 中断の後に書きかけが 2 分続いたら、端末に書かず queue に入れる（nudge は入れない）
      if (c.draft && c.afterAbort && c.convId && !o.nudge && c.now - c.draftAt >= 120_000) {
        c.queue(c.convId, text);
        return { queued: true, delivered: Promise.resolve(false), recheck: async () => false, viaQueue: true };
      }
      else if (c.draft) return { queued: false, reason: "user-draft" };
      else if (c.cancelNext && !text.includes("OK") && text !== NUDGE_TEXT) {
        // 貼った後・Enter の前に取りやめた: 文が入力欄に残る（何も送らない既定）
        c.cancelNext = false;
        c.leftover = text;
        c.draft = true;
        c.draftAt = c.now;
        return { queued: false, reason: "changed-before-enter" };
      } else c.write(text);
    }
    return done();
  };
}

export interface Rig {
  c: FakeCodex;
  d: NoticeDelivery;
  disk: Map<string, PendingRecord[]>;
  logs: string[];
  /** center を SIGKILL して起動し直す（file から戻す）。 */
  killCenter(): void;
  /** 時間を進め、変化のたびに poke、5 秒ごとに timer の代わりの poke。 */
  advance(ms: number): Promise<void>;
  poke(): Promise<void>;
  /** 改名（rig の session 名も替わる）。 */
  rename(to: string): void;
  readonly session: string;
}

export function makeRig(session0 = "s", opts: { restoreOnStart?: boolean } = {}): Rig {
  let session = session0;
  const c = new FakeCodex();
  const disk = new Map<string, PendingRecord[]>();
  const logs: string[] = [];
  let gen = 0;
  const mk = (): NoticeDelivery => {
    const my = ++gen;
    const alive = () => my === gen; // SIGKILL された center は、何も書かない
    const enq = fakeEnqueue(c);
    return createNoticeDelivery({
      enqueue: async (s, t, o) => (alive() ? enq(s, t, o) : { queued: false, reason: "dead" }),
      probe: () => (alive() ? c.probe() : undefined),
      hasNotice: async (_s, text, conv, since) => (alive() ? c.seen(conv, text, since) : undefined),
      begin: async (_s, text, conv) => (alive() ? c.rows(conv, text) : undefined),
      persist: (s, r) => void (!alive() ? undefined : r.length === 0 ? disk.delete(s) : disk.set(s, JSON.parse(JSON.stringify(r)))),
      log: (m) => logs.push(m),
      now: () => c.now,
      timerMs: 0,
    });
  };
  const rig: Rig = {
    get session() { return session; },
    rename(to) {
      rig.d.rename(session, to);
      session = to;
    },
    c,
    d: mk(),
    disk,
    logs,
    killCenter() {
      rig.d = mk();
      const r = disk.get(session);
      if (r) rig.d.restore(session, JSON.parse(JSON.stringify(r)));
    },
    async poke() {
      await rig.d.poke(session);
    },
    async advance(ms) {
      let sinceTimer = 0;
      for (let t = 0; t < ms; t += 100) {
        c.step(100);
        sinceTimer += 100;
        if (c.changed || sinceTimer >= 5000) {
          c.changed = false;
          sinceTimer = 0;
          await rig.d.poke(session);
        }
      }
    },
  };
  void opts;
  return rig;
}
