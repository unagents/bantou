// 準備完了の規則（gate.onReady）: claude の session が準備完了になった時、その名前の預かりが file に在り、渡している途中の物でなければ渡す。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient } from "../src/server-link.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-sgr-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mk(o: { dir?: string; sleeping?: Set<string>; deliverTimeoutMs?: number } = {}) {
  const dir = o.dir ?? mkdtempSync(join(work, "g-"));
  const store = createNoticeStore(join(dir, "pending"), () => {});
  const sleeping = o.sleeping ?? new Set<string>();
  const ctl = { up: false, got: [] as string[], wakes: 0 };
  const gate = createSleepGate({
    clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
    wake: async () => void ctl.wakes++,
    deliver: async (_n, text) => {
      if (!ctl.up) return { ok: false, reason: "no peer" };
      ctl.got.push(text);
      return { ok: true };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: (n) => `${n}-cap`,
    store,
    sessionNames: () => ["a1", "z1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: o.deliverTimeoutMs ?? 60,
  });
  const held = () => store.loadAll().reduce((n, r) => n + r.records.length, 0);
  return { dir, gate, ctl, held };
}

test("180 秒（ここでは 60 ms）で諦めた物は file に残り、次の準備完了で 1 回渡る", async () => {
  const { gate, ctl, held } = mk();
  await gate.adopt("a1", [{ id: 1, from_name: "p", text: "hello" }], { deliver: false });
  await gate.deliverKept("a1", [{ id: 1, from_name: "p", text: "hello" }]);
  await wait(150); // 諦める
  assert.equal(ctl.got.length, 0);
  assert.equal(held(), 1, "諦めた物が file から消えた");
  ctl.up = true;
  await gate.onReady("a1");
  await gate.onReady("a1"); // 2 度目の準備完了でも 2 度は渡さない
  await wait(50);
  assert.equal(ctl.got.filter((t) => t.includes("hello")).length, 1);
  assert.equal(held(), 0);
  await gate.close();
});

test("渡している途中の物は、準備完了で重ねて渡さない", async () => {
  const { gate, ctl, held } = mk({ deliverTimeoutMs: 5_000 });
  await gate.adopt("a1", [{ id: 1, from_name: "p", text: "once" }], { deliver: false });
  await gate.deliverKept("a1", [{ id: 1, from_name: "p", text: "once" }]);
  await wait(20); // deliverKept が渡そうとしている途中
  await gate.onReady("a1");
  ctl.up = true;
  await gate.onReady("a1");
  await wait(60);
  assert.equal(ctl.got.filter((t) => t.includes("once")).length, 1);
  assert.equal(held(), 0);
  await gate.close();
});

test("眠っている session は準備完了の規則で起こさず、渡さない（file に残る）", async () => {
  const sleeping = new Set(["a1"]);
  const { gate, ctl, held } = mk({ sleeping });
  await gate.adopt("a1", [{ id: 1, from_name: "p", text: "zz" }], { deliver: false });
  ctl.up = true;
  await gate.onReady("a1");
  await wait(30);
  assert.equal(ctl.wakes, 0);
  assert.equal(ctl.got.length, 0);
  assert.equal(held(), 1);
  await gate.close();
});

test("center の終了で渡している途中の物は file に残り、次の起動の準備完了（restoreStored より先）で渡る。別の session には渡らない", async () => {
  const a = mk({ deliverTimeoutMs: 5_000 });
  await a.gate.adopt("a1", [{ id: 1, from_name: "p", text: "after" }], { deliver: false });
  await a.gate.deliverKept("a1", [{ id: 1, from_name: "p", text: "after" }]);
  await wait(20);
  await a.gate.close();
  await wait(20);
  assert.equal(a.held(), 1, "終了で file から消えた");
  const b = mk({ dir: a.dir });
  b.ctl.up = true;
  await b.gate.onReady("z1");
  await b.gate.onReady("a1");
  await b.gate.restoreStored(); // 重ねて渡さない
  await wait(50);
  assert.equal(b.ctl.got.filter((t) => t.includes("after")).length, 1);
  assert.equal(b.held(), 0);
  await b.gate.close();
});

test("預かりが無い時、準備完了は何もしない", async () => {
  const { gate, ctl } = mk();
  ctl.up = true;
  await gate.onReady("a1");
  await wait(20);
  assert.equal(ctl.got.length, 0);
  await gate.close();
});
