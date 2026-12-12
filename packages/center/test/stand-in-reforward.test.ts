// 身代わりが、center 自身の転送（起きた claude 宛て）を受けた時に、預かり直して 2 重に転送しない。
// 起きた直後は、身代わりの登録が broker にまだ残る事がある（外し終わりの遅れ・印の無い送り）。その間の転送が身代わりに落ちると、
// 直す前は身代わりがそれを預かり直し、頭の文を 2 重にしてもう 1 度転送していた（1 通が 2 回届く）。
// 部品は本物（createSleepGate・createNoticeStore）。broker と claude だけ偽物（同名の一番新しい登録 = 身代わりが在ればそこへ落ちる）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { createSleepGate, sleepMessageText } from "../src/sleep-gate.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-sirf-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("身代わりに落ちた center 自身の転送は、預かり直さず、claude へ 1 回だけ（頭の文は 1 つ）届く", async () => {
  const dir = mkdtempSync(join(work, "r1-"));
  const store = createNoticeStore(join(dir, "pending-sleep-messages"), () => {});
  const sleeping = new Set<string>(["a1"]);
  /** broker に登録されている身代わり（peer 名 → 受け口）。 */
  const registered = new Map<string, { id: string; h: (m: LinkInbound) => void }>();
  const got: string[] = [];
  let woke = 0;
  let seq = 100;
  const gate = createSleepGate({
    clientFactory: (p) => {
      let h: (m: LinkInbound) => void = () => {};
      const id = `stand-in-${p}`;
      return {
        connect: async () => {
          registered.set(p, { id, h: (m) => h(m) });
        },
        close: async () => {
          registered.delete(p);
        },
        send: async () => ({}),
        onMessage: (f: (m: LinkInbound) => void) => {
          h = f;
          return () => {};
        },
        peer: { id },
      } as unknown as LinkClient;
    },
    wake: async (n) => {
      woke++;
      sleeping.delete(n);
    },
    // center の peer から、同名の一番新しい登録へ送る（身代わりが残っていればそこへ落ちる）
    deliver: async (name, text) => {
      const s = registered.get(`${name}-cap`);
      if (s) {
        const m = { from_id: "center-peer", from_name: "bantou-center-x", text, id: seq++, sent_at: new Date().toISOString() } as LinkInbound;
        setImmediate(() => s.h(m));
        return { ok: true, to: s.id };
      }
      got.push(text);
      return { ok: true, to: "claude" };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: (n) => `${n}-cap`,
    self: () => ({ name: "bantou-center-x" }),
    store,
    sessionNames: () => ["a1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 2_000,
  });
  const orig = { id: 1, from_name: "agent-messenger-cap", text: "hello" };
  // 止める前に引き取った物（file に残す）
  await gate.adopt("a1", [orig], { deliver: false });
  // 眠っていて身代わりが立っている
  await gate.sync("a1", true);
  assert.ok(registered.has("a1-cap"));
  // 他の道で起きた（身代わりの登録はまだ外れていない）。準備完了の受け渡しが走る
  sleeping.delete("a1");
  await gate.onReady("a1");
  await wait(60);
  // 身代わりを外す（起きた側の sync）
  await gate.sync("a1", false);
  await wait(200);
  const want = sleepMessageText({ ...orig, msgId: 1 } as unknown as LinkInbound);
  assert.deepEqual(got, [want], `claude へは 1 回だけ、頭の文 1 つで届く: ${JSON.stringify(got)}`);
  assert.equal(woke, 0, "自分の転送で session を起こさない");
  assert.equal(store.loadAll().reduce((n, r) => n + r.records.length, 0), 0, "預かりは残らない");
  await gate.close();
});

test("他の peer から届いた、たまたま転送の頭の文で始まる message は捨てずに預かり、起きた後に 1 回届く", async () => {
  const dir = mkdtempSync(join(work, "r2-"));
  const store = createNoticeStore(join(dir, "pending-sleep-messages"), () => {});
  const sleeping = new Set<string>(["a1"]);
  const registered = new Map<string, { id: string; h: (m: LinkInbound) => void }>();
  const got: string[] = [];
  let woke = 0;
  const gate = createSleepGate({
    clientFactory: (p) => {
      let h: (m: LinkInbound) => void = () => {};
      const id = `stand-in-${p}`;
      return {
        connect: async () => {
          registered.set(p, { id, h: (m) => h(m) });
        },
        close: async () => {
          registered.delete(p);
        },
        send: async () => ({}),
        onMessage: (f: (m: LinkInbound) => void) => {
          h = f;
          return () => {};
        },
        peer: { id },
      } as unknown as LinkClient;
    },
    wake: async (n) => {
      woke++;
      sleeping.delete(n);
    },
    deliver: async (name, text) => {
      const s = registered.get(`${name}-cap`);
      if (s) return { ok: true, to: s.id };
      got.push(text);
      return { ok: true, to: "claude" };
    },
    isSleeping: (n) => sleeping.has(n),
    peerName: (n) => `${n}-cap`,
    self: () => ({ name: "bantou-center-x" }),
    store,
    sessionNames: () => ["a1"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 2_000,
  });
  await gate.sync("a1", true);
  const si = registered.get("a1-cap");
  assert.ok(si);
  // 他の peer（center でも身代わりでもない）から、転送の頭の文で始まる message（例: 受けた転送をそのまま回した物）
  const m = { from_id: "other-peer", from_name: "b1-cap", text: "[session が止まっている間に届いた message。送り手: x] hi", id: 7, sent_at: new Date().toISOString() } as LinkInbound;
  si.h(m);
  await wait(200);
  assert.equal(woke, 1, "session を起こす");
  assert.deepEqual(got, [sleepMessageText(m)], `claude へ 1 回届く: ${JSON.stringify(got)}`);
  assert.equal(store.loadAll().reduce((n, r) => n + r.records.length, 0), 0, "渡した後は預かりに残らない");
  await gate.close();
});
