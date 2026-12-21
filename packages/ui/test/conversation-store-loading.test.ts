// #92: latest の頁を待つ間・失敗・時間切れ・再試行・session の切り替え・購読の切れの、store の状態。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationApi } from "../api/conversation";
import { createConversationStore, historyErrorText, HistoryTimeoutError } from "../composables/conversationStore";
import type { ConversationEvent, ConversationLiveItem, ConversationPage } from "../types/conversation";

const ev = (seq: number, sessionId: string): ConversationEvent => ({
  kind: "user_message", seq, at: seq, sessionId, text: `${sessionId}-${seq}`, from: { kind: "desktop" }, queued: false,
});
const pageOf = (session: string, n: number, epoch = "e1"): ConversationPage => {
  const events = Array.from({ length: n }, (_, i) => ev(i + 1, session));
  return { events, oldestSeq: events[0]?.seq ?? null, headSeq: n, epoch, hasOlder: false, truncatedBefore: false, partial: [] };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

type Handlers = Parameters<ConversationApi["subscribe"]>[2];

/** 偽の center: 頁の問い合わせは test が答えるまで返らない。購読の handler も test から呼ぶ。 */
function fakeCenter() {
  const pages: { session: string; before: number | null; resolve: (p: ConversationPage) => void; reject: (e: unknown) => void }[] = [];
  const subs: { session: string; vars: () => { after: number; epoch: string | null }; h: Handlers; stopped: boolean }[] = [];
  const state = { asksHang: false, askCalls: 0 };
  const api: ConversationApi = {
    page(session, before) {
      return new Promise<ConversationPage>((resolve, reject) => pages.push({ session, before, resolve, reject }));
    },
    subscribe(session, vars, h) {
      const sub = { session, vars, h, stopped: false };
      subs.push(sub);
      return () => { sub.stopped = true; };
    },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk() { return { result: "ok" as const }; },
    pendingAsks() {
      state.askCalls++;
      return state.asksHang ? new Promise(() => {}) : Promise.resolve([]);
    },
  };
  return {
    api, pages, subs, state,
    live: (session: string) => subs.filter((s) => s.session === session && !s.stopped),
    latestCalls: (session: string) => pages.filter((p) => p.session === session && p.before === null).length,
  };
}

test("#92 取る間は loading、届いたら履歴と購読。0 件の成功は error でも loading でもない", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const changes: string[] = [];
  st.onChange((s) => changes.push(s));
  const opening = st.open("a");
  assert.deepEqual(st.loadOf("a"), { phase: "loading" });
  assert.equal(st.get("a"), undefined);
  assert.equal(c.subs.length, 0);
  assert.ok(changes.includes("a"));
  c.pages[0]!.resolve(pageOf("a", 3));
  await opening;
  assert.equal(st.loadOf("a"), null);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(c.live("a")[0]!.vars(), { after: 3, epoch: "e1" });

  const empty = st.open("z");
  c.pages[1]!.resolve(pageOf("z", 0));
  await empty;
  assert.equal(st.loadOf("z"), null);
  assert.deepEqual(st.get("z")!.events, []);
});

test("#92 失敗は error（文は伏せる）。再試行で取り直して復旧し、連打しても 1 本しか取らない", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const opening = st.open("a");
  c.pages[0]!.reject(Object.assign(new Error("GET https://host.example/graphql?token=SECRET failed"), { status: 502 }));
  await opening;
  const load = st.loadOf("a");
  assert.deepEqual(load, { phase: "error", message: "サーバーの応答 HTTP 502" });
  assert.equal(st.get("a"), undefined);
  assert.equal(c.subs.length, 0);

  const r1 = st.retry("a");
  const r2 = st.retry("a");
  const r3 = st.retry("a");
  assert.deepEqual(st.loadOf("a"), { phase: "loading" });
  assert.equal(c.latestCalls("a"), 2);
  c.pages[1]!.resolve(pageOf("a", 2));
  await Promise.all([r1, r2, r3]);
  assert.equal(st.loadOf("a"), null);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
  assert.equal(c.live("a").length, 1);
  // 取り終えた後の retry は何もしない
  await st.retry("a");
  assert.equal(c.latestCalls("a"), 2);
});

test("#92 historyErrorText: 種類だけを出し、server・transport の文は出さない", () => {
  assert.equal(historyErrorText(new HistoryTimeoutError()), "15秒待っても応答がありません");
  assert.equal(historyErrorText(Object.assign(new Error("x"), { code: "OPERATION_FAILED" })), "サーバーの応答 OPERATION_FAILED");
  assert.equal(historyErrorText(Object.assign(new Error("x"), { code: "https://host/?token=SECRET" })), "通信に失敗しました");
  assert.equal(historyErrorText(new TypeError("Failed to fetch https://host/graphql?token=SECRET")), "通信に失敗しました");
  assert.equal(historyErrorText("token=SECRET"), "通信に失敗しました");
});

test("#92 無応答は時間切れで error。後から届いた答えは使わず、再試行で復旧する", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api, { historyTimeoutMs: 20 });
  await st.open("a");
  assert.equal(st.loadOf("a")?.phase, "error");
  assert.match((st.loadOf("a") as { message: string }).message, /待っても応答がありません/);
  // 時間切れの後に、遅れた答えが届く
  c.pages[0]!.resolve(pageOf("a", 9));
  await settle();
  assert.equal(st.get("a"), undefined);
  assert.equal(st.loadOf("a")?.phase, "error");
  assert.equal(c.subs.length, 0);

  const again = st.retry("a");
  assert.equal(c.latestCalls("a"), 2);
  c.pages[1]!.resolve(pageOf("a", 2));
  await again;
  assert.equal(st.loadOf("a"), null);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
});

test("#92 時間切れは履歴の取得だけ: 購読と pendingAsks が黙っていても error にならない", async () => {
  const c = fakeCenter();
  c.state.asksHang = true;
  const st = createConversationStore(c.api, { historyTimeoutMs: 20 });
  void st.open("a");
  c.pages[0]!.resolve(pageOf("a", 2));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(st.loadOf("a"), null);
  assert.equal(st.linkOf("a"), null);
  // pendingAsks を待たずに、履歴と購読が在る
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
  assert.equal(c.live("a").length, 1);
});

test("#92 A を取る間に B へ: 遅れた A の答えで B を書き換えず、A の購読も始めない。A へ戻っても重ねて取らない", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const oa = st.open("a");
  st.close("a");
  const ob = st.open("b");
  c.pages[1]!.resolve(pageOf("b", 2));
  await ob;
  // A へ戻る（まだ A の最初の問い合わせが返っていない）: 2 本目を出さない
  st.close("b");
  const oa2 = st.open("a");
  assert.equal(c.latestCalls("a"), 1);
  st.close("a");
  const ob2 = st.open("b");
  await ob2;
  c.pages[0]!.resolve(pageOf("a", 3));
  await Promise.all([oa, oa2]);
  await settle();
  assert.equal(st.isShown("a"), false);
  assert.equal(c.live("a").length, 0);
  assert.equal(st.isShown("b"), true);
  assert.equal(c.live("b").length, 1);
  assert.deepEqual(st.get("b")!.events.map((e) => (e as { text?: string }).text), ["b-1", "b-2"]);
  assert.equal(st.loadOf("b"), null);
  // 閉じた A に遅れて届いた頁は、手元にも取得の状態にも残さない
  assert.equal(st.get("a"), undefined);
  assert.equal(st.loadOf("a"), null);
});

test("#92 閉じた後に届いた頁は centerEpoch を巻き戻さない（古い epoch の session を今の center と同じと見なさず、取り直す）", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const oc = st.open("c");
  c.pages[0]!.resolve(pageOf("c", 2, "e1"));
  await oc;
  st.close("c");
  // A を取る間に閉じ、B が新しい epoch を持って来る
  const oa = st.open("a");
  st.close("a");
  assert.equal(st.loadOf("a"), null);
  const ob = st.open("b");
  c.pages[2]!.resolve(pageOf("b", 1, "e2"));
  await ob;
  // 遅れた A の答え（古い epoch）
  c.pages[1]!.resolve(pageOf("a", 3, "e1"));
  await oa;
  await settle();
  assert.equal(st.get("a"), undefined);
  assert.equal(st.loadOf("a"), null);
  assert.equal(c.live("a").length, 0);
  // 古い epoch の C は「今の center と同じ」ではない: 手元を使わず取り直す
  st.close("b");
  void st.open("c");
  assert.equal(c.latestCalls("c"), 2);
  assert.deepEqual(st.loadOf("c"), { phase: "loading" });
  assert.equal(st.get("c"), undefined);
});

test("#92 手元に在る session へ戻ると、頁も pendingAsks も待たずに履歴が在る", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const o = st.open("a");
  c.pages[0]!.resolve(pageOf("a", 3));
  await o;
  st.close("a");
  const ob = st.open("b");
  c.pages[1]!.resolve(pageOf("b", 1));
  await ob;
  st.close("b");
  c.state.asksHang = true;
  const calls = c.pages.length;
  void st.open("a");
  assert.equal(c.pages.length, calls);
  assert.equal(st.loadOf("a"), null);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(c.live("a")[0]!.vars(), { after: 3, epoch: "e1" });
});

test("#92 購読が切れても履歴は消さず、印だけ変える。つながったら印を外し、重なった seq は足さない", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const o = st.open("a");
  c.pages[0]!.resolve(pageOf("a", 3));
  await o;
  const sub = c.live("a")[0]!;
  sub.h.onStatus!("retrying", null);
  assert.equal(st.linkOf("a"), "retrying");
  assert.equal(st.loadOf("a"), null);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3]);
  sub.h.onOpen!(true);
  assert.equal(st.linkOf("a"), null);
  const items: ConversationLiveItem[] = [ev(3, "a"), ev(4, "a"), ev(4, "a"), ev(5, "a")];
  for (const i of items) sub.h.onItem(i);
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2, 3, 4, 5]);
  // 止めた購読からの知らせは使わない
  st.close("a");
  sub.h.onStatus!("retrying", null);
  assert.equal(st.linkOf("a"), null);
});

test("#92 epoch が変わった（resync）ら古い履歴を残さず loading。失敗しても再試行で購読まで戻る", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const o = st.open("a");
  c.pages[0]!.resolve(pageOf("a", 5));
  await o;
  const old = c.live("a")[0]!;
  old.h.onItem({ kind: "resync", seq: 0, at: 0, sessionId: "a", epoch: "e2" });
  assert.equal(old.stopped, true);
  assert.equal(st.get("a"), undefined);
  assert.deepEqual(st.loadOf("a"), { phase: "loading" });
  c.pages[1]!.reject(new Error("down"));
  await settle();
  assert.deepEqual(st.loadOf("a"), { phase: "error", message: "通信に失敗しました" });
  assert.equal(st.get("a"), undefined);

  const again = st.retry("a");
  c.pages[2]!.resolve(pageOf("a", 2, "e2"));
  await again;
  assert.equal(st.loadOf("a"), null);
  assert.equal(st.get("a")!.epoch, "e2");
  assert.deepEqual(st.get("a")!.events.map((e) => e.seq), [1, 2]);
  assert.equal(c.live("a").length, 1);
  assert.deepEqual(c.live("a")[0]!.vars(), { after: 2, epoch: "e2" });
});

test("#92 reset をまたいだ答えは使わない", async () => {
  const c = fakeCenter();
  const st = createConversationStore(c.api);
  const o = st.open("a");
  st.reset();
  c.pages[0]!.resolve(pageOf("a", 3));
  await o;
  await settle();
  assert.equal(st.get("a"), undefined);
  assert.equal(st.loadOf("a"), null);
  assert.equal(c.subs.length, 0);
});
