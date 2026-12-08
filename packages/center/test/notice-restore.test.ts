import assert from "node:assert/strict";
import { test } from "node:test";
import type { PendingRecord } from "../src/notice-delivery.js";
import type { NoticeStore } from "../src/notice-store.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { testTmp } from "./helpers/test-tmp.js";

// 書き換えた理由: 預かりの file の形が records（held / handed）になり、読み戻しが session の復帰の後（restoreStored）になったため。
const flush = () => new Promise((r) => setTimeout(r, 15));

function memStore(init: Record<string, PendingRecord[]>) {
  const m = new Map(Object.entries(init));
  const store: NoticeStore = {
    save: (s, r) => void (r.length === 0 ? m.delete(s) : m.set(s, r)),
    loadAll: () => [...m].map(([session, records]) => ({ session, records })),
  };
  return { m, store };
}
const held = (text: string): PendingRecord => ({ text, status: "held" });

function bridge(o: { store: NoticeStore; names?: () => string[] | undefined; seen?: (n: string, t: string) => Promise<boolean | undefined> }) {
  const sent: [string, string][] = [];
  const b = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => "idle",
    probe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }),
    enqueue: async (n, t) => (sent.push([n, t]), { queued: true, delivered: Promise.resolve(false), recheck: async () => false }),
    store: o.store,
    ...(o.names ? { sessionNames: o.names } : {}),
    alreadyDelivered: o.seen ?? (async () => false),
    log: () => {},
  } as never);
  return { sent, b };
}

test("不具合1: 起動し直した直後（session の一覧がまだ空）に、預かりの file を消さない。復帰の後に戻す", async () => {
  const { m, store } = memStore({ a: [held("x")] });
  let names: string[] = []; // sessions.restore() の前は空
  const { sent, b } = bridge({ store, names: () => names });
  await flush();
  assert.equal(m.has("a"), true, "復帰の前に消えた");
  names = ["a"];
  b.restoreStored();
  await flush();
  assert.deepEqual(sent, [["a", "x"]]);
});

test("起動: 復帰の後に session が無い預かりは、渡さずに消す", async () => {
  const { m, store } = memStore({ a: [held("x")], gone: [held("y")] });
  const { sent, b } = bridge({ store, names: () => ["a"] });
  b.restoreStored();
  await flush();
  assert.deepEqual(sent, [["a", "x"]]);
  assert.equal(m.has("gone"), false);
});

test("起動: session の一覧が読めない時は消さず、そのまま渡す", async () => {
  const { m, store } = memStore({ gone: [held("y")] });
  const { sent, b } = bridge({ store, names: () => undefined });
  b.restoreStored();
  await flush();
  assert.deepEqual(sent, [["gone", "y"]]);
  assert.ok(m.size <= 1);
});

test("戻した知らせ: 渡していない物（held）は記録を見ずに渡す（同じ本文の前の行で消さない）", async () => {
  const { store } = memStore({ a: [held("done")], b: [held("new")], c: [held("unk")] });
  const { sent, b } = bridge({ store, seen: async (_n, t) => (t === "done" ? true : t === "new" ? false : undefined) });
  b.restoreStored();
  await flush();
  assert.deepEqual(sent.map((s) => s[1]).sort(), ["done", "new", "unk"]);
});

test("前の形の file（texts だけ）も読める", async () => {
  const { createNoticeStore } = await import("../src/notice-store.js");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(testTmp(), "pn-"));
  try {
    writeFileSync(join(dir, "a.json"), JSON.stringify({ session: "a", texts: ["old"] }));
    const st = createNoticeStore(dir, () => {});
    assert.deepEqual(st.loadAll(), [{ session: "a", records: [{ text: "old", status: "held" }] }]);
  } finally {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  }
});
