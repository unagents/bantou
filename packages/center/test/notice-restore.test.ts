import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoticeDelivery } from "../src/notice-delivery.js";
import type { NoticeStore } from "../src/notice-store.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";

const flush = () => new Promise((r) => setTimeout(r, 15));

function memStore(init: Record<string, string[]>) {
  const m = new Map(Object.entries(init));
  const store: NoticeStore = {
    save: (s, t) => void (t.length === 0 ? m.delete(s) : m.set(s, t)),
    loadAll: () => [...m].map(([session, texts]) => ({ session, texts })),
  };
  return { m, store };
}

function bridge(o: { store: NoticeStore; names?: () => string[] | undefined; seen?: (n: string, t: string) => Promise<boolean | undefined> }) {
  const sent: [string, string][] = [];
  createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => "idle",
    enqueue: async (n, t) => (sent.push([n, t]), { queued: true, delivered: Promise.resolve(true), recheck: async () => true }),
    store: o.store,
    ...(o.names ? { sessionNames: o.names } : {}),
    ...(o.seen ? { alreadyDelivered: o.seen } : {}),
    log: () => {},
  } as never);
  return sent;
}

test("起動: session が無い預かりは渡さずに消す", async () => {
  const { m, store } = memStore({ a: ["x"], gone: ["y"] });
  const sent = bridge({ store, names: () => ["a"] });
  await flush();
  assert.deepEqual(sent, [["a", "x"]]);
  assert.equal(m.has("gone"), false);
});

test("起動: session の一覧が読めない時は消さず、そのまま渡す", async () => {
  const { m, store } = memStore({ gone: ["y"] });
  const sent = bridge({ store, names: () => undefined });
  await flush();
  assert.deepEqual(sent, [["gone", "y"]]);
  assert.ok(m.size <= 1);
});

test("戻した知らせ: 記録に既に在れば渡さない / 無ければ渡す / 確かめられなければ渡す", async () => {
  const { store } = memStore({ a: ["done"], b: ["new"], c: ["unk"] });
  const sent = bridge({ store, seen: async (_n, t) => (t === "done" ? true : t === "new" ? false : undefined) });
  await flush();
  assert.deepEqual(sent.map((s) => s[1]).sort(), ["new", "unk"]);
});

test("戻した知らせの確認は 1 回だけ（後から来た知らせは確かめない）", async () => {
  let calls = 0;
  const d = createNoticeDelivery({
    enqueue: async () => ({ queued: true, delivered: Promise.resolve(true), recheck: async () => true }),
    log: () => {},
    alreadyDelivered: async () => (calls++, false),
  });
  d.restore("s", ["r"]);
  await flush();
  d.submit("s", { from: "p", text: "t" });
  await flush();
  assert.equal(calls, 1);
});
