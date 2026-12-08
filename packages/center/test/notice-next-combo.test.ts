// fix/stand-in-loss（身代わりの控え・adoptAwakeSpools）と fix/claude-notice-gap（止める時の預かり・gate.onReady）の組み合わせ。
// 部品は本物（createSleepGate・createNoticeStore・spoolWrite・adoptAwakeSpools）。claude と broker だけ偽物。
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient } from "../src/server-link.js";
import { createSleepGate, sleepMessageText } from "../src/sleep-gate.js";
import { adoptAwakeSpools, spoolWrite, standInSpoolDir } from "../src/stand-in.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-nnc-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peer = (n: string) => `${n}-cap`;

/** 1 つの center の分（同じ state dir を渡せば、center の起動し直し）。 */
function center(o: { dir: string; sleeping?: Set<string>; deliverTimeoutMs?: number; names?: string[] }) {
  const store = createNoticeStore(join(o.dir, "pending-sleep-messages"), () => {});
  const sleeping = o.sleeping ?? new Set<string>();
  const ctl = { up: false, got: [] as string[], wakes: 0 };
  const gate = createSleepGate({
    clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
    wake: async (n) => {
      ctl.wakes++;
      sleeping.delete(n);
    },
    deliver: async (_n, text) => {
      if (!ctl.up) return { ok: false, reason: "no peer" };
      ctl.got.push(text);
      return { ok: true };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: peer,
    store,
    sessionNames: () => o.names ?? ["a1", "b1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: o.deliverTimeoutMs ?? 60,
  });
  const held = (name?: string) => store.loadAll().filter((r) => !name || r.session === name).reduce((n, r) => n + r.records.length, 0);
  const count = (s: string) => ctl.got.filter((t) => t.includes(s)).length;
  return { store, gate, ctl, sleeping, held, count };
}

test("c: 眠っている claude の身代わりが受けて控えに残した直後に center が落ちる → 新しい center で起こした claude に 1 回だけ届く", async () => {
  const dir = mkdtempSync(join(work, "c-"));
  const root = join(dir, "stand-in-spool");
  // 前の center: a1 は眠っている。身代わりの子が受けて控えに書いた所で、center ごと SIGKILL（子の手前で止まる = 預かりの file にはまだ無い）
  spoolWrite(standInSpoolDir(root, peer("a1")), 7, { from_name: "p", text: "spooled-once" }, () => {});
  // 前の center が止める時に引き取った物も預かりに在る（組み合わせ）
  const old = center({ dir });
  await old.gate.adopt("a1", [{ id: 1, from_name: "p", text: "taken-once" }], { deliver: false });
  // 新しい center: 起動の順（sessions.restore → standIn.restoreStored → adoptAwakeSpools → sleepGate.restoreStored）
  const c = center({ dir, sleeping: new Set(["a1"]) });
  adoptAwakeSpools({ root, sessions: [{ name: "a1", sleeping: true, standIn: false }], peerName: peer, store: c.store, format: sleepMessageText, log: () => {} });
  // 眠っている session の控えは adoptAwakeSpools が触らない（身代わりの子が起動の後に受け直す）
  assert.equal(readdirSync(standInSpoolDir(root, peer("a1"))).filter((f) => f.endsWith(".json")).length, 1);
  await c.gate.restoreStored();
  await wait(20);
  // 起こした（restoreStored が wake）。身代わりの子が控えを受け直した事にする（同じ id は 1 度だけ）
  c.ctl.up = true;
  await c.gate.onReady("a1");
  await wait(80);
  assert.equal(c.count("taken-once"), 1);
  await c.gate.close();
});

test("c': 起きている claude の控え（身代わりの子が残した物）を起動で移し、準備完了で 1 回だけ渡す。控えも預かりも空になる", async () => {
  const dir = mkdtempSync(join(work, "c2-"));
  const root = join(dir, "stand-in-spool");
  spoolWrite(standInSpoolDir(root, peer("a1")), 3, { from_name: "p", text: "awake-spool" }, () => {});
  const prev = center({ dir });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "kept-on-close" }], { deliver: false });
  await prev.gate.close();
  const c = center({ dir });
  adoptAwakeSpools({ root, sessions: [{ name: "a1", sleeping: false, standIn: false }], peerName: peer, store: c.store, format: sleepMessageText, log: () => {} });
  assert.equal(c.held("a1"), 2, "移す時に、止める時の預かりを上書きした");
  await c.gate.restoreStored();
  c.ctl.up = true;
  await c.gate.onReady("a1");
  await c.gate.onReady("a1");
  await wait(80);
  assert.equal(c.count("awake-spool"), 1);
  assert.equal(c.count("kept-on-close"), 1);
  assert.equal(c.held(), 0);
  assert.deepEqual(readdirSync(standInSpoolDir(root, peer("a1"))).filter((f) => f.endsWith(".json")), []);
  await c.gate.close();
});

test("起動の順の穴: 準備完了が adoptAwakeSpools より先に来ても、移した控えは渡り、file に残らない", { todo: "未修正: onReady が先に unsent を埋めると、restoreStored は unsent に在る名前を飛ばし、後で移した控えを読まない。次の渡し終わりの save で file からも消える（報告に記載）" }, async () => {
  const dir = mkdtempSync(join(work, "o-"));
  const root = join(dir, "stand-in-spool");
  const prev = center({ dir });
  await prev.gate.adopt("a1", [{ id: 1, from_name: "p", text: "first" }], { deliver: false });
  await prev.gate.close();
  spoolWrite(standInSpoolDir(root, peer("a1")), 3, { from_name: "p", text: "late-spool" }, () => {});
  const c = center({ dir, deliverTimeoutMs: 5_000 });
  await c.gate.onReady("a1"); // sessions.restore の間に準備完了（まだ渡せない）
  adoptAwakeSpools({ root, sessions: [{ name: "a1", sleeping: false, standIn: false }], peerName: peer, store: c.store, format: sleepMessageText, log: () => {} });
  await c.gate.restoreStored();
  c.ctl.up = true;
  await wait(100);
  await c.gate.onReady("a1");
  await wait(80);
  assert.equal(c.count("first"), 1);
  assert.equal(c.count("late-spool"), 1);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("d: 渡せず諦めた物は file に残るが増え続けない。準備完了の度に 2 度以上渡さない", async () => {
  const dir = mkdtempSync(join(work, "d-"));
  const c = center({ dir });
  await c.gate.adopt("a1", [{ id: 1, from_name: "p", text: "give-up" }], { deliver: false });
  // 準備完了が何度来ても、相手が居ない間は諦めて file に残す。件数は 1 のまま
  for (let i = 0; i < 4; i++) {
    await c.gate.onReady("a1");
    await wait(90);
    assert.equal(c.held("a1"), 1, `諦めた物が増えた・消えた（${i + 1} 回目）`);
  }
  // 同じ id を重ねて引き取っても増えない
  await c.gate.adopt("a1", [{ id: 1, from_name: "p", text: "give-up" }], { deliver: false });
  assert.equal(c.held("a1"), 1);
  c.ctl.up = true;
  await c.gate.onReady("a1");
  await c.gate.onReady("a1");
  await wait(80);
  await c.gate.onReady("a1");
  await wait(40);
  assert.equal(c.count("give-up"), 1);
  assert.equal(c.held(), 0);
  await c.gate.close();
});

test("d: 相手の居ない預かりは session を消すまで残り、消すと file から消える。別の session には渡らない", async () => {
  const dir = mkdtempSync(join(work, "d2-"));
  const c = center({ dir });
  await c.gate.adopt("a1", [{ id: 1, from_name: "p", text: "orphan" }], { deliver: false });
  await c.gate.onReady("a1");
  await wait(90);
  assert.equal(c.held("a1"), 1);
  c.ctl.up = true;
  await c.gate.onReady("b1");
  await wait(30);
  assert.equal(c.count("orphan"), 0);
  await c.gate.drop("a1");
  assert.equal(c.held(), 0);
  await c.gate.close();
  // 次の center でも戻らない
  const n = center({ dir });
  n.ctl.up = true;
  await n.gate.restoreStored();
  await n.gate.onReady("a1");
  await wait(30);
  assert.equal(n.count("orphan"), 0);
  await n.gate.close();
});

test("改名: 預かりは新しい名前へ移り、古い名前の file は消える", async () => {
  const dir = mkdtempSync(join(work, "r-"));
  const c = center({ dir, names: ["a1", "a2"] });
  await c.gate.adopt("a1", [{ id: 1, from_name: "p", text: "moved" }], { deliver: false });
  await c.gate.drop("a1", "a2");
  assert.equal(c.held("a1"), 0);
  assert.equal(c.held("a2"), 1);
  c.ctl.up = true;
  await c.gate.onReady("a2");
  await wait(60);
  assert.equal(c.count("moved"), 1);
  assert.equal(c.held(), 0);
  await c.gate.close();
});
