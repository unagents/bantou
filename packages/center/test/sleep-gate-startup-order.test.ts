// center の起動の順（sessions.restore → standIn.restoreStored → adoptAwakeSpools → sleepGate.restoreStored）と、
// 準備完了（gate.onReady）・引き取り（adopt）・改名・削除が、復元（restoreStored）より先に来る時。
// 部品は本物（createSleepGate・createNoticeStore・spoolWrite・adoptAwakeSpools）。claude と broker だけ偽物。daemon と同じく restoring: true で作る。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore, type NoticeStore } from "../src/notice-store.js";
import type { LinkClient } from "../src/server-link.js";
import { createSleepGate, sleepMessageText } from "../src/sleep-gate.js";
import { adoptAwakeSpools, spoolWrite, standInSpoolDir } from "../src/stand-in.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-sgso-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peer = (n: string) => `${n}-cap`;

function center(o: { dir: string; sleeping?: Set<string>; names?: string[]; store?: NoticeStore; restoring?: boolean }) {
  const store = o.store ?? createNoticeStore(join(o.dir, "pending-sleep-messages"), () => {});
  const sleeping = o.sleeping ?? new Set<string>();
  const ctl = { up: true, got: [] as { to: string; text: string }[], wakes: 0 };
  const gate = createSleepGate({
    clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
    wake: async (n) => {
      ctl.wakes++;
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
  const fileStore = createNoticeStore(join(o.dir, "pending-sleep-messages"), () => {});
  const held = (name?: string) => fileStore.loadAll().filter((r) => !name || r.session === name).reduce((n, r) => n + r.records.length, 0);
  const count = (s: string, to?: string) => ctl.got.filter((g) => g.text.includes(s) && (!to || g.to === to)).length;
  return { store, gate, ctl, sleeping, held, count };
}

/** 前の center: a1 の預かり 1 件（止める時に引き取った物）と、a1 の身代わりの控え 2 件。 */
async function previous(dir: string, root: string): Promise<void> {
  const prev = center({ dir, restoring: false });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "held-one" }], { deliver: false });
  await prev.gate.close();
  spoolWrite(standInSpoolDir(root, peer("a1")), 3, { from_name: "p", text: "spool-one" }, () => {});
  spoolWrite(standInSpoolDir(root, peer("a1")), 4, { from_name: "p", text: "spool-two" }, () => {});
}
const spoolLeft = (root: string): string[] => {
  try {
    return readdirSync(standInSpoolDir(root, peer("a1"))).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
};
const adoptSpools = (c: ReturnType<typeof center>, root: string): void =>
  adoptAwakeSpools({ root, sessions: [{ name: "a1", sleeping: false, standIn: false }], peerName: peer, store: c.store, format: sleepMessageText, log: () => {} });

test("1: 準備完了が adoptAwakeSpools より先に来る → 預かり 1 件と控え 2 件が各 1 回だけ渡り、file と控えが空になる", async () => {
  const dir = mkdtempSync(join(work, "o1-"));
  const root = join(dir, "stand-in-spool");
  await previous(dir, root);
  const c = center({ dir });
  c.ctl.up = false; // claude の messenger はまだ登録されていない（渡す途中）
  await c.gate.onReady("a1");
  await wait(20);
  adoptSpools(c, root);
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  for (const t of ["held-one", "spool-one", "spool-two"]) assert.equal(c.count(t, "a1"), 1, t);
  assert.equal(c.held(), 0);
  assert.deepEqual(spoolLeft(root), []);
  await c.gate.close();
});

test("2: 準備完了が adoptAwakeSpools と restoreStored の間に来る → 各 1 回だけ渡り、file と控えが空になる", async () => {
  const dir = mkdtempSync(join(work, "o2-"));
  const root = join(dir, "stand-in-spool");
  await previous(dir, root);
  const c = center({ dir });
  c.ctl.up = false;
  adoptSpools(c, root);
  await c.gate.onReady("a1");
  await wait(20);
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  for (const t of ["held-one", "spool-one", "spool-two"]) assert.equal(c.count(t, "a1"), 1, t);
  assert.equal(c.held(), 0);
  assert.deepEqual(spoolLeft(root), []);
  await c.gate.close();
});

test("3: 復元の前の adopt・改名・削除は、file に在った物を消さず別の session に渡さない（削除した session の物だけ消える）", async () => {
  const dir = mkdtempSync(join(work, "o3-"));
  const prev = center({ dir, restoring: false, names: ["a1", "b1", "c1"] });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "a-held" }], { deliver: false });
  await prev.gate.adopt("b1", [{ id: 2, from_name: "p", text: "b-held" }], { deliver: false });
  await prev.gate.adopt("c1", [{ id: 3, from_name: "p", text: "c-held" }], { deliver: false });
  await prev.gate.adopt("d1", [{ id: 4, from_name: "p", text: "d-held" }], { deliver: false });
  await prev.gate.close();
  const c = center({ dir, names: ["a1", "b2", "d1"] });
  c.ctl.up = false;
  await c.gate.adopt("a1", [{ id: 9, from_name: "p", text: "a-new" }], { deliver: false });
  await c.gate.drop("b1", "b2");
  await c.gate.drop("c1");
  assert.equal(c.held("a1"), 2, "復元の前の adopt が file の物を上書きした");
  assert.equal(c.held("b2"), 1, "復元の前の改名で file の物が移らなかった");
  assert.equal(c.held("b1"), 0);
  assert.equal(c.held("c1"), 0, "削除した session の物が残った");
  assert.equal(c.held("d1"), 1, "関係ない session の物が消えた");
  c.ctl.up = true;
  await c.gate.restoreStored();
  await wait(80);
  for (const n of ["a1", "b2", "d1"]) await c.gate.onReady(n);
  await wait(60);
  assert.equal(c.count("a-held", "a1"), 1);
  assert.equal(c.count("a-new", "a1"), 1);
  assert.equal(c.count("b-held", "b2"), 1);
  assert.equal(c.count("d-held", "d1"), 1);
  assert.equal(c.count("c-held"), 0);
  assert.equal(c.ctl.got.length, 4, JSON.stringify(c.ctl.got));
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("4: file が壊れている・読めない時も、復元の前に留まらず、後から来た知らせが渡る", async () => {
  const dir = mkdtempSync(join(work, "o4-"));
  const pdir = join(dir, "pending-sleep-messages");
  mkdirSync(pdir, { recursive: true });
  writeFileSync(join(pdir, "broken.json"), "{not json");
  const real = createNoticeStore(pdir, () => {});
  let fail = true;
  const store: NoticeStore = {
    save: (s, r) => real.save(s, r),
    loadAll: () => {
      if (fail) throw new Error("読めない");
      return real.loadAll();
    },
  };
  const c = center({ dir, store });
  await c.gate.onReady("a1");
  await c.gate.restoreStored(); // 投げない
  fail = false;
  await c.gate.adopt("a1", [{ id: 5, from_name: "p", text: "later" }]);
  await wait(60);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("later", "a1"), 1);
  assert.equal(c.held("a1"), 0);
  await c.gate.close();
});

test("5: 眠っている session は、復元の前の準備完了で起きない", async () => {
  const dir = mkdtempSync(join(work, "o5-"));
  const prev = center({ dir, restoring: false });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "sleepy" }], { deliver: false });
  await prev.gate.close();
  const sleeping = new Set(["a1"]);
  const c = center({ dir, sleeping, names: ["a1"] });
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.ctl.wakes, 0);
  assert.equal(c.count("sleepy"), 0);
  assert.equal(c.held("a1"), 1);
  await c.gate.close();
});
