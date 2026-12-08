// 預かりの重複除きの鍵（messageKey）は、messenger の id・送り手の id・送った時刻・本文から作る。
// broker が起動し直して id を 1 から振り直すと、別の message が同じ id になりうる。同じ id で中身の違う 2 件は、どの道でも 2 件とも渡る。
// 同じ message を別の道（身代わりが受けた・控えから読んだ・止める時に引き取った）から得たら、同じ鍵になり 1 回だけ渡る。
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { messageKey } from "../src/message-key.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer } from "../src/server-link.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createProcessStandInClient, spoolRead, spoolWrite } from "../src/stand-in.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-mkey-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peer = (n: string) => `${n}-cap`;

// broker が起動し直す前と後で、同じ id 1 が別の message に振られた
const A = { id: 1, from_id: "p-old", from_name: "p", text: "first", sent_at: "2026-01-01T00:00:00.000Z" };
const B = { id: 1, from_id: "p-new", from_name: "p", text: "second", sent_at: "2026-01-01T00:05:00.000Z" };

function center(o: { dir: string; sleeping?: Set<string> }) {
  const store = createNoticeStore(join(o.dir, "pending-sleep-messages"), () => {});
  const sleeping = o.sleeping ?? new Set<string>();
  const ctl = { got: [] as { to: string; text: string }[], inbound: new Map<string, (m: LinkInbound) => void>() };
  const gate = createSleepGate({
    clientFactory: (p) =>
      ({
        connect: async () => {},
        close: async () => {},
        send: async () => ({}),
        onMessage: (h: (m: LinkInbound) => void) => {
          ctl.inbound.set(p, h);
          return () => {};
        },
        peer: { id: "s" },
      }) as unknown as LinkClient,
    wake: async (n) => {
      sleeping.delete(n);
    },
    deliver: async (to, text) => {
      ctl.got.push({ to, text });
      return { ok: true };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: peer,
    store,
    sessionNames: () => ["a1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 2_000,
  });
  const count = (s: string) => ctl.got.filter((g) => g.text.includes(s)).length;
  return { gate, ctl, count, store };
}

test("a1: 止める時に引き取った、同じ id で中身の違う 2 件は、2 件とも渡る", async () => {
  const c = center({ dir: mkdtempSync(join(work, "a1-")) });
  await c.gate.adopt("a1", [A], { deliver: false });
  await c.gate.adopt("a1", [B], { deliver: false });
  await c.gate.deliverKept("a1", [A, B]);
  await wait(80);
  assert.equal(c.count("first"), 1);
  assert.equal(c.count("second"), 1);
  await c.gate.close();
});

test("a2: 身代わりが受けた、同じ id で中身の違う 2 件は、2 件とも渡る", async () => {
  const c = center({ dir: mkdtempSync(join(work, "a2-")), sleeping: new Set(["a1"]) });
  await c.gate.sync("a1", true);
  const h = c.ctl.inbound.get(peer("a1"))!;
  h({ ...A } as LinkInbound);
  h({ ...B } as LinkInbound);
  await wait(120);
  await c.gate.onReady("a1");
  await wait(80);
  assert.equal(c.count("first"), 1);
  assert.equal(c.count("second"), 1);
  await c.gate.close();
});

test("a3: 同じ message を身代わりと止める時の引き取りの 2 つの道から得ても、1 回だけ渡る", async () => {
  const c = center({ dir: mkdtempSync(join(work, "a3-")) });
  // 止める時の引き取り（takeUnread の形）で file に残した後、身代わりの控えから同じ物（親が付ける形）を受けた
  await c.gate.adopt("a1", [A], { deliver: false });
  await c.gate.adopt("a1", [{ ...A, from_name: "p (filled)" }], { deliver: false });
  await c.gate.deliverKept("a1", [A]);
  await wait(80);
  assert.equal(c.count("first"), 1);
  await c.gate.close();
});

test("b: 控えに同じ id で中身の違う 2 件を書いても、2 件とも残り、file 名に id も本文も出ない", () => {
  const dir = mkdtempSync(join(work, "b-"));
  assert.equal(spoolWrite(dir, 1, { from_id: A.from_id, from_name: A.from_name, text: A.text, sent_at: A.sent_at }, () => {}), true);
  assert.equal(spoolWrite(dir, 1, { from_id: B.from_id, from_name: B.from_name, text: B.text, sent_at: B.sent_at }, () => {}), true);
  const got = spoolRead(dir, () => {});
  assert.deepEqual(got.map((r) => r.message.text).sort(), ["first", "second"]);
  for (const f of readdirSync(dir)) assert.ok(!f.includes("first") && !/^0*1\.json$/.test(f), f);
  // 控えから読んだ物の鍵は、身代わりが受けた物・引き取った物と同じ
  assert.deepEqual(got.map((r) => messageKey({ ...r.message, id: r.id })).sort(), [messageKey(A), messageKey(B)].sort());
});

test("鍵: 送り手の名前（client が後から埋める）と mode・meta は鍵に入らない。id・送り手の id・時刻・本文のどれかが違えば別の鍵", () => {
  assert.equal(messageKey(A), messageKey({ ...A, from_name: "", mode: "pull", meta: null } as typeof A));
  assert.equal(messageKey(A), messageKey({ msgId: 1, from_id: A.from_id, sent_at: A.sent_at, text: A.text }));
  for (const d of [{ id: 2 }, { from_id: "x" }, { sent_at: "2026-01-02T00:00:00.000Z" }, { text: "other" }]) assert.notEqual(messageKey(A), messageKey({ ...A, ...d }));
  assert.match(messageKey(A), /^k:[0-9a-f]{32}$/);
});

const fakeChild = (lines: unknown[]): string[] => [
  process.execPath,
  "-e",
  `for (const l of ${JSON.stringify(lines.map((l) => JSON.stringify(l)))}) process.stdout.write(l + "\\n"); setTimeout(() => {}, 3000); process.on("SIGTERM", () => { process.stdout.write(JSON.stringify({ bye: true }) + "\\n"); process.exit(0); });`,
];

test("c: 身代わりの client は、同じ id で中身の違う 2 件を 2 件とも渡し、同じ物が 2 度来たら 1 度だけ渡す", async () => {
  const msg = (m: typeof A) => ({ message: { from_id: m.from_id, from_name: m.from_name, text: m.text, sent_at: m.sent_at, mode: "pull", meta: null }, id: m.id });
  const s = createProcessStandInClient("a1-cap", () => {}, { command: fakeChild([{ ready: true, id: "peer-1" }, msg(A), msg(A), msg(B)]), env: {}, readyTimeoutMs: 10_000 });
  const got: LinkInbound[] = [];
  s.onMessage((m) => {
    got.push(m);
  });
  await s.connect();
  await wait(300);
  await s.close();
  assert.deepEqual(got.map((m) => m.text), ["first", "second"]);
});

test("d: 止める時の引き取り（takeUnread）は、同じ id で中身の違う 2 件を 2 件とも返し、同じ物が 2 度来たら 1 度だけ返す", async () => {
  const regs: LinkPeer[] = [{ id: "old", name: "a1-cap" } as LinkPeer, { id: "new", name: "a1-cap" } as LinkPeer];
  const raw = (m: typeof A) => ({ ...m, to_id: "x", mode: "pull", delivered: 0, acknowledged: 0 });
  const box: Record<string, unknown[]> = { old: [raw(A)], new: [raw(B), raw(A)] };
  const centerClient = {
    connect: async () => {},
    close: async () => {},
    send: async () => ({}),
    onMessage: () => () => {},
    peer: { id: "center" },
    listPeers: async () => [{ id: "center", name: "bantou-center-0123456789" }, ...regs] as LinkPeer[],
  } as unknown as LinkClient;
  const link = createServerLink({
    name: "bantou-center-0123456789",
    log: () => {},
    clientFactory: () => centerClient,
    brokerPost: async (p, b) => (p === "/poll-messages" ? { messages: box[(b as { id: string }).id] ?? [] } : { messages: [] }),
  });
  await link.connectKeeping();
  const got = await link.takeUnread("a1-cap", 2_000);
  assert.deepEqual(got.map((m) => m.text).sort(), ["first", "second"]);
  // 引き取った物の鍵は、身代わりが受けた物と同じ
  assert.deepEqual(got.map((m) => messageKey(m)).sort(), [messageKey(A), messageKey(B)].sort());
  await link.close();
});

test("前の形: 途中の版の控え（<id>.json）と預かり（m:<id>）も読めて、全件が渡る", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(work, "old-"));
  // 途中の版の控え: <id>.json（sent_at なし）。同じ id で新しい形の物も並ぶ
  const sd = join(dir, "spool");
  mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, "0000000000000001.json"), JSON.stringify({ id: 1, message: { from_id: "p-old", from_name: "p", text: "old-spool" } }));
  spoolWrite(sd, 1, { from_id: B.from_id, from_name: B.from_name, text: B.text, sent_at: B.sent_at }, () => {});
  const got = spoolRead(sd, () => {});
  assert.deepEqual(got.map((r) => r.message.text), ["old-spool", "second"]);
  // 途中の版の預かり: id = "m:<id>"
  const c = center({ dir });
  c.store.save("a1", [{ text: "[session が止まっている間に届いた message。送り手: p] old-store", status: "held", id: "m:1" } as never]);
  await c.gate.restoreStored();
  await wait(60);
  await c.gate.onReady("a1");
  await wait(60);
  assert.equal(c.count("old-store"), 1);
  await c.gate.close();
});
