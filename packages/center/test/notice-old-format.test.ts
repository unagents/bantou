/**
 * 0.1.82（7ac5db9）の center が書いた預かりの file を、今の code が読む時。
 * 0.1.82 は handed の時に at（渡した時刻）・since・nudged を書く。nudges・stoppedAt は書かない。
 * その形の file から戻しても、知らせは消えず、同じ会話に 2 回入らない。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import { createNoticeDelivery, MAX_RESENDS, NUDGE_TEXT, type Probe } from "../src/notice-delivery.js";
import { testTmp } from "./helpers/test-tmp.js";

const T0 = Date.parse("2026-01-02T03:04:05.000Z");
const N = "[messenger message from o-cap]\n";

/** 0.1.82 の records() が書く形（v: 2。file 名は notice-store と同じ）。 */
function oldFile(dir: string, records: object[]): void {
  writeFileSync(join(dir, `${createHash("sha256").update("s").digest("hex").slice(0, 32)}.json`), JSON.stringify({ v: 2, session: "s", records }));
}

function harness(dir: string, opts: { lines: Map<string, number>; probe: Probe; past?: "delivered" | "resend" | "missing" }) {
  const clock = { ms: T0 + 60_000 };
  const sent: { text: string; route: string; nudge?: boolean }[] = [];
  const asked: { text: string; sentAt?: number }[] = [];
  const store = createNoticeStore(dir, () => {});
  const d = createNoticeDelivery({
    enqueue: async (_s, text, o) => {
      sent.push({ text, route: o.route, ...(o.nudge ? { nudge: true } : {}) });
      return { queued: true, route: o.route } as never;
    },
    probe: () => opts.probe,
    // 記録の行: sentAt 以後に渡した物で、行が在る本文だけ true（行を 1 つ使ったら減らす）
    hasNotice: async (_s, text, _c, _since, sentAt) => {
      asked.push({ text, ...(sentAt !== undefined ? { sentAt } : {}) });
      const n = opts.lines.get(text) ?? 0;
      if (sentAt === undefined || n <= 0) return false;
      opts.lines.set(text, n - 1);
      return true;
    },
    ...(opts.past ? { pastNotice: async () => opts.past } : {}),
    begin: async () => 0,
    persist: (n, r) => store.save(n, r),
    log: () => {},
    idleResendMs: 1000,
    now: () => clock.ms,
    timerMs: 2 ** 30,
  });
  for (const { session, records } of store.loadAll()) d.restore(session, records);
  return { d, sent, asked, clock, store };
}

const idle = (conv: string, afterAbort = false): Probe => ({ running: true, state: "idle", conversationId: conv, afterAbort, firstTurnStarted: true, ready: true });

test("0.1.82 の file: 同じ会話の handed（queue・terminal）は、渡した時刻（at）で記録と照合し、在れば消して入れ直さない", async () => {
  const dir = mkdtempSync(join(testTmp(), "tmp-oldfmt-"));
  try {
    oldFile(dir, [
      { text: `${N}Q1`, status: "handed", route: "queue", conversationId: "c1", at: T0, resends: 0, since: 3 },
      { text: `${N}T1`, status: "handed", route: "terminal", conversationId: "c1", at: T0 + 10, resends: 0, since: 0 },
    ]);
    const h = harness(dir, { lines: new Map([[`${N}Q1`, 1], [`${N}T1`, 1]]), probe: idle("c1") });
    await h.d.poke("s");
    await h.d.settle("s");
    assert.deepEqual(h.asked.map((a) => a.sentAt).sort(), [T0, T0 + 10], "at が照合に渡る");
    assert.deepEqual(h.sent, [], "入れ直さない");
    assert.deepEqual(h.store.loadAll(), [], "消えた（届いた）");
    h.d.forget("s");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("0.1.82 の file: 記録に無い handed（queue）は消えず、nudged 済み（nudges 無し）でも中断の後の 1 行の回数は上限を守り、記録に出れば消える", async () => {
  const dir = mkdtempSync(join(testTmp(), "tmp-oldfmt-"));
  try {
    oldFile(dir, [{ text: `${N}Q2`, status: "handed", route: "queue", conversationId: "c1", at: T0, resends: 0, since: 0, nudged: true }]);
    const lines = new Map<string, number>();
    const h = harness(dir, { lines, probe: idle("c1", true) });
    for (let i = 0; i < MAX_RESENDS + 3; i++) {
      await h.d.poke("s");
      await h.d.settle("s");
      h.clock.ms += 1500;
    }
    const nudges = h.sent.filter((x) => x.text === NUDGE_TEXT).length;
    assert.ok(nudges >= 1 && nudges <= MAX_RESENDS, `nudge ${nudges} 回`);
    assert.equal(h.sent.filter((x) => x.text.includes("Q2")).length, 0, "中断の後は本文を入れ直さない（queue に残っている）");
    assert.equal(h.store.loadAll()[0]?.records.length, 1, "消えない");
    lines.set(`${N}Q2`, 1);
    await h.d.poke("s");
    await h.d.settle("s");
    assert.deepEqual(h.store.loadAll(), [], "記録に出たら消える");
    h.d.forget("s");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("0.1.82 の file: 別の会話で起きた handed（queue）は、前の会話で届いていれば入れず、無ければ 1 回だけ入れる", async () => {
  for (const [past, expect] of [["delivered", 0], ["missing", 1], ["resend", 1]] as const) {
    const dir = mkdtempSync(join(testTmp(), "tmp-oldfmt-"));
    try {
      oldFile(dir, [{ text: `${N}Q3`, status: "handed", route: "queue", conversationId: "old", at: T0, resends: 0, since: 0 }]);
      const lines = new Map<string, number>();
      const h = harness(dir, { lines, probe: idle("new"), past });
      for (let i = 0; i < 4; i++) {
        await h.d.poke("s");
        await h.d.settle("s");
        h.clock.ms += 200;
        // 入れた物は、次の確かめで記録に在る
        for (const x of h.sent) if (x.text.includes("Q3")) lines.set(x.text, 1);
      }
      assert.equal(h.sent.filter((x) => x.text.includes("Q3")).length, expect, `${past}: 入れた回数`);
      if (expect === 0) assert.deepEqual(h.store.loadAll(), [], `${past}: 消えた`);
      h.d.forget("s");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("0.1.82 の file: held（resent 済み）は 1 回だけ入れる", async () => {
  const dir = mkdtempSync(join(testTmp(), "tmp-oldfmt-"));
  try {
    oldFile(dir, [{ text: `${N}H1`, status: "held", resends: 1, resent: true }]);
    const lines = new Map<string, number>();
    const h = harness(dir, { lines, probe: idle("c1") });
    for (let i = 0; i < 4; i++) {
      await h.d.poke("s");
      await h.d.settle("s");
      h.clock.ms += 200;
      for (const x of h.sent) if (x.text.includes("H1")) lines.set(x.text, 1);
    }
    assert.equal(h.sent.filter((x) => x.text.includes("H1")).length, 1);
    h.d.forget("s");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
