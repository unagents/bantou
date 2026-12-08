// 眠っている間の預かり（pending-sleep-messages）を、本文でなく id で突き合わせる。
// 同じ本文で id の違う物はまとめない。同じ id の物は、起動し直しの後に引き取り直しても、控えを消す前に落ちても 1 回だけ渡る。
// 前の版（0.1.82。id の無い file）も読めて、全件が渡る。部品は本物（createSleepGate・createNoticeStore・spoolWrite・adoptAwakeSpools）。claude と broker だけ偽物。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { createSleepGate, sleepMessageText } from "../src/sleep-gate.js";
import { adoptAwakeSpools, spoolWrite, standInSpoolDir } from "../src/stand-in.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-sgid-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peer = (n: string) => `${n}-cap`;
const storeDir = (dir: string) => join(dir, "pending-sleep-messages");

function center(o: { dir: string; sleeping?: Set<string>; names?: string[]; restoring?: boolean }) {
  const store = createNoticeStore(storeDir(o.dir), () => {});
  const sleeping = o.sleeping ?? new Set<string>();
  const ctl = { up: true, got: [] as { to: string; text: string }[], inbound: new Map<string, (m: LinkInbound) => void>() };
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
      if (!ctl.up) return { ok: false, reason: "no peer" };
      ctl.got.push({ to, text });
      return { ok: true };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: peer,
    store,
    sessionNames: () => o.names ?? ["a1", "b1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 2_000,
    restoring: o.restoring ?? true,
  });
  const held = (name?: string) => store.loadAll().filter((r) => !name || r.session === name).reduce((n, r) => n + r.records.length, 0);
  const count = (s: string, to?: string) => ctl.got.filter((g) => g.text.includes(s) && (!to || g.to === to)).length;
  return { store, gate, ctl, sleeping, held, count };
}
const fileIds = (dir: string, session: string): unknown[] => {
  const c = createNoticeStore(storeDir(dir), () => {});
  return (c.loadAll().find((r) => r.session === session)?.records ?? []).map((r) => (r as { id?: unknown }).id);
};
const spoolLeft = (root: string, name: string): string[] => {
  try {
    return readdirSync(standInSpoolDir(root, peer(name))).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
};

test("1: 同じ本文で id の違う 2 件は、file に別々の id で残り、起動し直しの後に 2 件とも渡る", async () => {
  const dir = mkdtempSync(join(work, "i1-"));
  const prev = center({ dir, restoring: false });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "same" }, { id: 2, from_name: "p", text: "same" }], { deliver: false });
  await prev.gate.close();
  const ids = fileIds(dir, "a1");
  assert.equal(ids.length, 2);
  assert.ok(ids.every((i) => typeof i === "string" && i.length > 0), "預かりの 1 件ごとに id が在る");
  assert.notEqual(ids[0], ids[1]);
  const c = center({ dir });
  await c.gate.onReady("a1"); // 復元の前
  await c.gate.restoreStored();
  await wait(60);
  await c.gate.onReady("a1"); // 復元の後
  await wait(40);
  assert.equal(c.count("same", "a1"), 2);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("2: 復元の前に同じ本文の別の message を引き取っても、file の物と合わせて 3 件とも渡る", async () => {
  const dir = mkdtempSync(join(work, "i2-"));
  const prev = center({ dir, restoring: false });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "same" }, { id: 2, from_name: "p", text: "same" }], { deliver: false });
  await prev.gate.close();
  const c = center({ dir });
  c.ctl.up = false;
  await c.gate.adopt("a1", [{ id: 3, from_name: "p", text: "same" }], { deliver: true });
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("same", "a1"), 3);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("3: 改名しても、同じ本文で id の違う物は 2 件とも新しい名前へ渡る（旧名・新名の両方に同じ本文が在っても）", async () => {
  const dir = mkdtempSync(join(work, "i3-"));
  const prev = center({ dir, restoring: false, names: ["a1", "a2"] });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "same" }, { id: 2, from_name: "p", text: "same" }], { deliver: false });
  await prev.gate.adopt("a2", [{ id: 5, from_name: "p", text: "same" }], { deliver: false });
  await prev.gate.close();
  const c = center({ dir, names: ["a2"] });
  await c.gate.drop("a1", "a2"); // 復元の前の改名
  await c.gate.restoreStored();
  await wait(60);
  await c.gate.onReady("a2");
  await wait(40);
  assert.equal(c.count("same", "a2"), 3);
  assert.equal(c.count("same", "a1"), 0);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("4: 同じ id の物は、起動し直しの後に引き取り直しても 1 回だけ渡る", async () => {
  const dir = mkdtempSync(join(work, "i4-"));
  const prev = center({ dir, restoring: false });
  await prev.gate.adopt("a1", [{ id: 7, from_name: "p", text: "once" }], { deliver: false });
  await prev.gate.close();
  const c = center({ dir });
  c.ctl.up = false;
  await c.gate.adopt("a1", [{ id: 7, from_name: "p", text: "once" }], { deliver: true }); // 復元の前に引き取り直す
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(80);
  await c.gate.adopt("a1", [{ id: 7, from_name: "p", text: "once" }], { deliver: true }); // 復元の後にもう 1 度
  await c.gate.onReady("a1");
  await wait(60);
  assert.equal(c.count("once", "a1"), 1);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("5: 身代わりの控えを預かりへ移した後、控えを消す前に落ちても 1 回だけ渡る（控えの id を引き継ぐ）", async () => {
  const dir = mkdtempSync(join(work, "i5-"));
  const root = join(dir, "stand-in-spool");
  const msg = { from_name: "p", text: "spooled" };
  spoolWrite(standInSpoolDir(root, peer("a1")), 11, msg, () => {});
  const store = createNoticeStore(storeDir(dir), () => {});
  const adopt = (s = store) => adoptAwakeSpools({ root, sessions: [{ name: "a1", sleeping: false, standIn: false }], peerName: peer, store: s, format: sleepMessageText, log: () => {} });
  adopt();
  // 落ちた: 控えは消えていない（移した後、消す前）
  spoolWrite(standInSpoolDir(root, peer("a1")), 11, msg, () => {});
  assert.equal(fileIds(dir, "a1").length, 1);
  const c = center({ dir });
  adopt(c.store);
  assert.equal(fileIds(dir, "a1").length, 1, "同じ id の控えを 2 度移さない");
  await c.gate.restoreStored();
  await wait(60);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("spooled", "a1"), 1);
  assert.equal(c.held(), 0);
  assert.deepEqual(spoolLeft(root, "a1"), []);
  await c.gate.close();
});

test("6: 身代わりが控えから受け直した物（同じ id）は、file に在る物と合わせて 1 回だけ渡る", async () => {
  const dir = mkdtempSync(join(work, "i6-"));
  const sleeping = new Set(["a1"]);
  const prev = center({ dir, restoring: false, sleeping });
  await prev.gate.sync("a1", true);
  prev.ctl.up = false;
  // 眠っている間に届いた（id つき）。起こす途中で落ちる
  const p = prev.ctl.inbound.get(peer("a1"))!;
  p({ from_name: "q", text: "twice?", id: 21 } as LinkInbound);
  p({ from_name: "q", text: "twice?", id: 22 } as LinkInbound);
  await wait(20);
  await prev.gate.close();
  assert.equal(fileIds(dir, "a1").length, 2);
  const c = center({ dir, sleeping: new Set(["a1"]) });
  await c.gate.sync("a1", true);
  // 新しい center の身代わりが、控えから同じ id を受け直す（復元の前）
  const h = c.ctl.inbound.get(peer("a1"))!;
  h({ from_name: "q", text: "twice?", id: 21 } as LinkInbound);
  await c.gate.restoreStored();
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("twice?", "a1"), 2);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("7: 0.1.82 の形の file（id が無い。同じ本文が 2 件）を読めて、2 件とも渡る。渡した後は file が空になる", async () => {
  const dir = mkdtempSync(join(work, "i7-"));
  const sd = storeDir(dir);
  mkdirSync(sd, { recursive: true });
  const { createHash } = await import("node:crypto");
  const file = join(sd, `${createHash("sha256").update("a1").digest("hex").slice(0, 32)}.json`);
  const t = sleepMessageText({ from_name: "p", text: "legacy" });
  writeFileSync(file, JSON.stringify({ v: 2, session: "a1", records: [{ text: t, status: "held" }, { text: t, status: "held" }] }));
  const c = center({ dir });
  c.ctl.up = false;
  await c.gate.adopt("a1", [{ id: 9, from_name: "p", text: "fresh" }], { deliver: false }); // 復元の前の書き込み
  await c.gate.onReady("a1");
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("legacy", "a1"), 2);
  assert.equal(c.count("fresh", "a1"), 1);
  assert.equal(c.held(), 0);
  assert.throws(() => readFileSync(file));
  await c.gate.close();
});
