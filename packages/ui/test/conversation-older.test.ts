// UI10: 上の端での取り足しと終わりの印（芯の単体）。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationApi } from "../api/conversation";
import { createConversationStore } from "../composables/conversationStore";
import { edgeMarkOf, FILL_MAX_PAGES, OlderLoader, oneLineOf, rowsOf, ScrollFollow, truncationMarkOf, VirtualRows } from "../composables/conversationView";
import type { ConversationEvent, ConversationPage } from "../types/conversation";

const ev = (seq: number): ConversationEvent => ({ kind: "user_message", seq, at: seq, sessionId: "s", text: `m${seq}`, from: { kind: "desktop" }, queued: false });

/** 偽の center: n 件の event。truncatedBefore で「捨てた」境を持てる。 */
function fakeCenter(n: number, opts: { truncatedBefore?: boolean; gate?: () => Promise<void> } = {}) {
  const all = Array.from({ length: n }, (_, i) => ev(i + 1));
  const calls: { before: number | null; limit: number }[] = [];
  const api: ConversationApi = {
    async page(_session, before, limit = 40) {
      calls.push({ before, limit });
      if (opts.gate) await opts.gate();
      const upto = before === null ? all : all.filter((e) => e.seq < before);
      const events = upto.slice(-limit);
      const hasOlder = upto.length > events.length;
      const p: ConversationPage = { events, oldestSeq: events[0]?.seq ?? null, headSeq: all.at(-1)?.seq ?? 0, epoch: "e1", hasOlder, truncatedBefore: !hasOlder && !!opts.truncatedBefore, partial: [] };
      return p;
    },
    subscribe() { return () => {}; },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk() { return { result: "ok" as const }; },
    async pendingAsks() { return []; },
  };
  return { api, calls };
}

/** 画面の代わり: 行の高さは seq ごとに違う（測った高さ）。scrollTop と窓の高さを持つ。 */
function screen(store: ReturnType<typeof createConversationStore>, viewport: number) {
  const rows = new VirtualRows(64);
  const follow = new ScrollFollow(rows);
  let scrollTop = 0;
  const pull = () => {
    const s = store.get("s")!;
    const r = rowsOf(s.events, s.partials, edgeMarkOf(s));
    follow.capture(scrollTop);
    rows.setKeys(r.map((x) => x.key));
    for (const x of r) rows.measure(x.key, x.type === "event" ? 30 + (x.event.seq % 7) * 11 : 24);
    scrollTop = follow.resolve(viewport);
    return r;
  };
  return {
    rows, follow, pull,
    get scrollTop() { return scrollTop; },
    scrollTo(y: number) { scrollTop = y; follow.onScroll(y, viewport); },
    /** 行 key の画面上の位置（窓の上端から） */
    screenY(key: string) { return rows.offsetOf(rows.indexOfKey(key)) - scrollTop; },
  };
}

test("1 万件の session を開くと、最初の問い合わせは最新の 40 件だけ", async () => {
  const c = fakeCenter(10_000);
  const st = createConversationStore(c.api);
  await st.open("s");
  assert.deepEqual(c.calls, [{ before: null, limit: 40 }]);
  const s = st.get("s")!;
  assert.equal(s.events.length, 40);
  assert.equal(s.events[0]!.seq, 9961);
  assert.equal(s.events.at(-1)!.seq, 10_000);
  assert.equal(s.hasOlder, true);
});

test("上へ scroll すると古い分が足され、見ていた行の画面上の位置が 1 px も動かない", async () => {
  const c = fakeCenter(10_000);
  const st = createConversationStore(c.api);
  await st.open("s");
  const viewport = 600;
  const sc = screen(st, viewport);
  sc.pull();
  const loader = new OlderLoader();
  // 下から上へ: まだ 1 画面より下なら取らない
  sc.scrollTo(viewport + 50);
  assert.equal(await loader.maybeLoad(sc.scrollTop, viewport, st.get("s")!.hasOlder, () => st.loadOlder("s")), null);
  assert.equal(c.calls.length, 1);
  // 上の端から 1 画面の所で取る
  sc.scrollTo(37);
  const i = sc.rows.indexAt(sc.scrollTop);
  const key = sc.rows.keyAt(i)!;
  const before = sc.screenY(key);
  const n = await loader.maybeLoad(sc.scrollTop, viewport, st.get("s")!.hasOlder, () => st.loadOlder("s"));
  assert.equal(n, 40);
  assert.deepEqual(c.calls.at(-1), { before: 9961, limit: 40 });
  sc.pull();
  assert.equal(st.get("s")!.events.length, 80);
  assert.equal(sc.screenY(key), before); // 1 px も動かない
  assert.ok(sc.scrollTop > 37);
  assert.equal(sc.follow.unseen, 0); // 上に足した分は「新しい発言」に数えない
});

test("取っている最中は重ねて取らない", async () => {
  let release!: () => void;
  let gated = false;
  const c = fakeCenter(1000, { gate: () => (gated ? new Promise<void>((r) => { release = r; }) : Promise.resolve()) });
  const st = createConversationStore(c.api);
  await st.open("s");
  gated = true;
  const loader = new OlderLoader();
  const load = () => st.loadOlder("s");
  const first = loader.maybeLoad(0, 600, true, load);
  assert.equal(loader.loading, true);
  assert.equal(await loader.maybeLoad(0, 600, true, load), null);
  assert.equal(await loader.maybeLoad(10, 600, true, load), null);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(c.calls.length, 2); // open + 1 回だけ
  release();
  assert.equal(await first, 40);
  assert.equal(loader.loading, false);
  gated = false;
  assert.equal(await loader.maybeLoad(0, 600, true, load), 40);
  assert.equal(c.calls.length, 3);
  // hasOlder が false なら取らない
  assert.equal(await loader.maybeLoad(0, 600, false, load), null);
});

test("最初の表示: 窓の高さ × 1.5 に足りなければ最大 5 頁取り足す", async () => {
  const c = fakeCenter(10_000);
  const st = createConversationStore(c.api);
  await st.open("s");
  const rows = new VirtualRows(64);
  const height = () => { rows.setKeys(rowsOf(st.get("s")!.events).map((r) => r.key)); return rows.total; };
  const loader = new OlderLoader();
  // 40 件 × 64 = 2560 px。窓 10000 px なら 15000 に足りない → 5 頁で止まる（6 頁目は取らない）
  const pages = await loader.fillInitial(10_000, height, () => st.get("s")!.hasOlder, () => st.loadOlder("s"));
  assert.equal(pages, FILL_MAX_PAGES);
  assert.equal(c.calls.length, 1 + 5);
  assert.equal(st.get("s")!.events.length, 240);
  // 足りるなら取らない: 窓 1000 → 1500 px < 240 × 64
  assert.equal(await loader.fillInitial(1000, height, () => st.get("s")!.hasOlder, () => st.loadOlder("s")), 0);
  // 足りた所で止まる: 40 件 = 2560 px、窓 2000 → 3000 px に 1 頁で届く
  const c2 = fakeCenter(10_000);
  const st2 = createConversationStore(c2.api);
  await st2.open("s");
  const rows2 = new VirtualRows(64);
  const h2 = () => { rows2.setKeys(rowsOf(st2.get("s")!.events).map((r) => r.key)); return rows2.total; };
  assert.equal(await loader.fillInitial(2000, h2, () => st2.get("s")!.hasOlder, () => st2.loadOlder("s")), 1);
  // 古い分が無くなれば 5 頁より前に止まる
  const c3 = fakeCenter(90);
  const st3 = createConversationStore(c3.api);
  await st3.open("s");
  const rows3 = new VirtualRows(64);
  const h3 = () => { rows3.setKeys(rowsOf(st3.get("s")!.events).map((r) => r.key)); return rows3.total; };
  assert.equal(await loader.fillInitial(10_000, h3, () => st3.get("s")!.hasOlder, () => st3.loadOlder("s")), 2);
  assert.equal(st3.get("s")!.hasOlder, false);
});

test("端まで行くと印: 捨てていなければ「会話の始まり」、捨てていれば「ここより前は残っていない」", async () => {
  for (const [truncatedBefore, kind, label] of [[false, "start", "会話の始まり"], [true, "lost", "ここより前は残っていない"]] as const) {
    const c = fakeCenter(100, { truncatedBefore });
    const st = createConversationStore(c.api);
    await st.open("s");
    const viewport = 600;
    const sc = screen(st, viewport);
    let r = sc.pull();
    assert.equal(edgeMarkOf(st.get("s")), null);
    assert.ok(!r.some((x) => x.type === "edge"));
    const loader = new OlderLoader();
    sc.scrollTo(0);
    while (st.get("s")!.hasOlder) {
      const key = sc.rows.keyAt(sc.rows.indexAt(sc.scrollTop))!;
      const y = sc.screenY(key);
      assert.notEqual(await loader.maybeLoad(sc.scrollTop, viewport, true, () => st.loadOlder("s")), null);
      r = sc.pull();
      assert.equal(sc.screenY(key), y); // 印が足された時も動かない
      sc.scrollTo(0);
    }
    assert.deepEqual(edgeMarkOf(st.get("s")), { kind, label });
    assert.equal(r[0]!.type, "edge");
    assert.equal(r[0]!.type === "edge" && r[0]!.mark.label, label);
    assert.equal(r.filter((x) => x.type === "edge").length, 1);
    assert.equal(r.length, 101);
  }
});

test("長い出力の省略の印: tool_call・tool_result の truncated を「省略（元の大きさ）」と出す", () => {
  const base = { at: 1, sessionId: "s" };
  const call: ConversationEvent = { ...base, seq: 1, kind: "tool_call", toolUseId: "t", name: "Bash", input: {}, truncated: true, originalBytes: 40_000 };
  const result: ConversationEvent = { ...base, seq: 2, kind: "tool_result", toolUseId: "t", content: "x", isError: false, truncated: true, originalBytes: 3 * 1024 * 1024 };
  const plain: ConversationEvent = { ...base, seq: 3, kind: "tool_result", toolUseId: "t", content: "x", isError: true };
  const noSize: ConversationEvent = { ...base, seq: 4, kind: "tool_call", toolUseId: "t", name: "Read", input: {}, truncated: true };
  assert.equal(oneLineOf(call), "tool: Bash 省略（元の大きさ 39.1 KiB）");
  assert.equal(oneLineOf(result), "tool result 省略（元の大きさ 3.0 MiB）");
  assert.equal(oneLineOf(plain), "tool result (error)");
  assert.equal(truncationMarkOf(plain), null);
  assert.equal(oneLineOf(noSize), "tool: Read 省略");
  assert.equal(truncationMarkOf(ev(5)), null);
});
