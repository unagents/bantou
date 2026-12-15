import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationApi } from "../api/conversation";
import { fromGql } from "../api/conversation";
import { createConversationStore } from "../composables/conversationStore";
import type { ConversationEvent, ConversationLiveItem, ConversationPage } from "../types/conversation";

const ev = (seq: number, sessionId = "s", text = `m${seq}`): ConversationEvent => ({
  kind: "user_message", seq, at: seq, sessionId, text, from: { kind: "desktop" }, queued: false,
});

/** 偽の center: session ごとの event・epoch を持ち、問い合わせと購読を記録する。 */
function fakeCenter() {
  const log: ConversationEvent[] = [];
  const buffers = new Map<string, ConversationEvent[]>();
  let epoch = "e1";
  const pageCalls: { session: string; before: number | null }[] = [];
  const subs: { session: string; vars: () => { after: number; epoch: string | null }; onItem: (i: ConversationLiveItem) => void; stopped: boolean }[] = [];
  const api: ConversationApi = {
    async page(session, before, limit = 40) {
      pageCalls.push({ session, before });
      const all = buffers.get(session) ?? [];
      const upto = before === null ? all : all.filter((e) => e.seq < before);
      const events = upto.slice(-limit);
      const p: ConversationPage = {
        events, oldestSeq: events[0]?.seq ?? null, headSeq: all.at(-1)?.seq ?? 0, epoch,
        hasOlder: upto.length > events.length, truncatedBefore: false, partial: [],
      };
      return p;
    },
    subscribe(session, vars, h) {
      const sub = { session, vars, onItem: h.onItem, stopped: false };
      subs.push(sub);
      return () => { sub.stopped = true; };
    },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk() { return { result: "ok" as const }; },
    async pendingAsks() { return []; },
  };
  return {
    api, pageCalls, subs, log,
    setEpoch: (e: string) => { epoch = e; },
    put(session: string, n: number) { buffers.set(session, Array.from({ length: n }, (_, i) => ev(i + 1, session))); },
    push(session: string, e: ConversationEvent) { (buffers.get(session) ?? buffers.set(session, []).get(session)!).push(e); },
    live: (session: string) => subs.filter((s) => s.session === session && !s.stopped).at(-1)!,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("latest の頁で始め、上に頁を足す（before = oldestSeq）", async () => {
  const c = fakeCenter();
  c.put("a", 100);
  const st = createConversationStore(c.api);
  await st.open("a");
  assert.deepEqual(c.pageCalls, [{ session: "a", before: null }]);
  assert.equal(st.get("a")!.oldestSeq, 61);
  assert.equal(st.get("a")!.headSeq, 100);
  assert.equal(await st.loadOlder("a"), 40);
  assert.deepEqual(c.pageCalls.at(-1), { session: "a", before: 61 });
  assert.equal(st.get("a")!.oldestSeq, 21);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), Array.from({ length: 80 }, (_, i) => i + 21));
});

test("切れて after で続きから受け、重ならない", async () => {
  const c = fakeCenter();
  c.put("a", 5);
  const st = createConversationStore(c.api);
  await st.open("a");
  const sub = c.live("a");
  assert.deepEqual(sub.vars(), { after: 5, epoch: "e1" });
  sub.onItem(ev(6, "a"));
  sub.onItem(ev(7, "a"));
  // つなぎ直し: 同じ購読が after を読み直す
  assert.equal(sub.vars().after, 7);
  // 重なって届いた分（6・7）は捨てる
  sub.onItem(ev(6, "a"));
  sub.onItem(ev(7, "a"));
  sub.onItem(ev(8, "a"));
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("別の session から戻った時は頁の問い合わせを出さず、after = 手元の headSeq で差分だけ受ける", async () => {
  const c = fakeCenter();
  c.put("a", 3);
  c.put("b", 3);
  const st = createConversationStore(c.api);
  await st.open("a");
  c.live("a").onItem(ev(4, "a"));
  st.close("a");
  await st.open("b");
  const before = c.pageCalls.length;
  await st.open("a");
  assert.equal(c.pageCalls.length, before);
  assert.deepEqual(c.live("a").vars(), { after: 4, epoch: "e1" });
  assert.equal(st.get("a")!.events.length, 4);
});

test("上限で捨てた session は latest から取り直す（表示していない古い session から捨てる）", async () => {
  const c = fakeCenter();
  c.put("a", 30);
  c.put("b", 30);
  c.put("c", 30);
  const st = createConversationStore(c.api, { maxEvents: 70 });
  await st.open("a");
  st.close("a");
  await st.open("b");
  st.close("b");
  await st.open("c");
  // 90 件 > 70: 表示していない一番古い a を捨てる
  assert.deepEqual(st.heldSessions().sort(), ["b", "c"]);
  st.close("c");
  const before = c.pageCalls.length;
  await st.open("a");
  assert.equal(c.pageCalls.length, before + 1);
  assert.deepEqual(c.pageCalls.at(-1), { session: "a", before: null });
  // a を取り直して b（一番古い非表示）が捨てられる
  assert.deepEqual(st.heldSessions().sort(), ["a", "c"]);
});

test("byte の上限でも捨てる", async () => {
  const c = fakeCenter();
  c.put("a", 10);
  c.put("b", 10);
  const one = new TextEncoder().encode(JSON.stringify(ev(1, "a"))).length;
  const st = createConversationStore(c.api, { maxBytes: one * 15 });
  await st.open("a");
  st.close("a");
  await st.open("b");
  assert.deepEqual(st.heldSessions(), ["b"]);
});

test("epoch の違う session は latest から取り直す", async () => {
  const c = fakeCenter();
  c.put("a", 3);
  c.put("b", 3);
  const st = createConversationStore(c.api);
  await st.open("a");
  st.close("a");
  c.setEpoch("e2"); // center の再起動
  c.put("a", 2);
  await st.open("b");
  const before = c.pageCalls.length;
  await st.open("a");
  assert.equal(c.pageCalls.length, before + 1);
  assert.equal(st.get("a")!.epoch, "e2");
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
});

test("partial の合成: messageId:index ごとに足し、確定の assistant_block で消し、turn_end で全部消す", async () => {
  const c = fakeCenter();
  c.put("a", 1);
  const st = createConversationStore(c.api);
  await st.open("a");
  const sub = c.live("a");
  const part = (messageId: string, index: number, textDelta: string): ConversationLiveItem => ({ kind: "partial", sessionId: "a", messageId, index, textDelta });
  sub.onItem(part("m1", 0, "こん"));
  sub.onItem(part("m1", 0, "にちは"));
  sub.onItem(part("m1", 1, "x"));
  sub.onItem(part("m2", 0, "y"));
  assert.equal(st.get("a")!.partials.get("m1:0")!.text, "こんにちは");
  assert.equal(st.get("a")!.partials.size, 3);
  sub.onItem({ kind: "assistant_block", seq: 2, at: 2, sessionId: "a", messageId: "m1", index: 0, block: "text", text: "こんにちは" });
  assert.equal(st.get("a")!.partials.has("m1:0"), false);
  assert.equal(st.get("a")!.partials.size, 2);
  assert.equal(st.get("a")!.headSeq, 2);
  sub.onItem({ kind: "turn_end", seq: 3, at: 3, sessionId: "a", result: "success" });
  assert.equal(st.get("a")!.partials.size, 0);
});

test("resync で手元を捨てて latest から取り直し、購読をつなぎ直す", async () => {
  const c = fakeCenter();
  c.put("a", 5);
  const st = createConversationStore(c.api);
  await st.open("a");
  const old = c.live("a");
  c.setEpoch("e2");
  c.put("a", 2);
  old.onItem({ kind: "resync", seq: 0, at: 0, sessionId: "a", epoch: "e2" });
  await tick();
  await tick();
  assert.equal(old.stopped, true);
  assert.deepEqual(c.pageCalls.at(-1), { session: "a", before: null });
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
  assert.deepEqual(c.live("a").vars(), { after: 2, epoch: "e2" });
});

test("fromGql: data を頭に広げ、partial を見分ける", () => {
  assert.deepEqual(fromGql({ kind: "notice", seq: 3, at: 9, sessionId: "x", data: { level: "warn", code: "c", text: "t" } }),
    { kind: "notice", seq: 3, at: 9, sessionId: "x", level: "warn", code: "c", text: "t" });
  assert.deepEqual(fromGql({ kind: "partial", seq: null, at: null, sessionId: "x", data: { messageId: "m", index: 1, textDelta: "d" } }),
    { kind: "partial", sessionId: "x", messageId: "m", index: 1, textDelta: "d" });
});

test("R36 M1 頁の取得の間に close したら、後から購読を始めない（表示中扱いにならない）", async () => {
  const c = fakeCenter();
  c.put("a", 3);
  c.put("b", 3);
  const st = createConversationStore(c.api);
  const opening = st.open("a");
  st.close("a");
  await st.open("b");
  await opening;
  assert.equal(st.isShown("a"), false);
  assert.equal(c.subs.filter((s) => s.session === "a" && !s.stopped).length, 0);
  assert.equal(st.isShown("b"), true);
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("resync: pendingAsks を待つ間に届いた event を捨てない", async () => {
  const c = fakeCenter();
  c.put("a", 3);
  const gate = deferred<[]>();
  let hold = false;
  const api = { ...c.api, pendingAsks: () => (hold ? gate.promise : Promise.resolve([])) };
  const st = createConversationStore(api);
  await st.open("a");
  const old = c.live("a");
  hold = true;
  old.onItem({ kind: "resync", seq: 0, at: 0, sessionId: "a", epoch: "e1" });
  await tick();
  await tick();
  const sub = c.live("a");
  assert.notEqual(sub, old);
  assert.deepEqual(sub.vars(), { after: 3, epoch: "e1" });
  sub.onItem(ev(4, "a"));
  sub.onItem(ev(4, "a"));
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3, 4]);
  gate.resolve([]);
  await tick();
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3, 4]);
});

test("resync: 頁の取得が遅くても、購読の after は頁の最後の番号", async () => {
  const c = fakeCenter();
  c.put("a", 3);
  const gate = deferred<void>();
  let hold = false;
  const api = { ...c.api, page: async (...args: Parameters<ConversationApi["page"]>) => { if (hold) await gate.promise; return c.api.page(...args); } };
  const st = createConversationStore(api);
  await st.open("a");
  hold = true;
  const p = st.resync("a");
  await tick();
  c.push("a", ev(4, "a"));
  gate.resolve();
  await p;
  assert.deepEqual(c.live("a").vars(), { after: 4, epoch: "e1" });
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3, 4]);
});

test("resync が重なったら、終わった後にもう一度取り直し、印は残らない", async () => {
  const c = fakeCenter();
  c.put("a", 2);
  const gate = deferred<void>();
  let hold = false;
  const api = { ...c.api, page: async (...args: Parameters<ConversationApi["page"]>) => { if (hold) await gate.promise; return c.api.page(...args); } };
  const st = createConversationStore(api);
  await st.open("a");
  hold = true;
  const p1 = st.resync("a");
  await tick();
  const p2 = st.resync("a");
  c.push("a", ev(3, "a"));
  hold = false;
  gate.resolve();
  await Promise.all([p1, p2]);
  await tick();
  await tick();
  assert.equal(c.subs.filter((s) => s.session === "a" && !s.stopped).length, 1);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3]);
  c.live("a").onItem(ev(4, "a"));
  assert.equal(st.get("a")!.headSeq, 4);
});
