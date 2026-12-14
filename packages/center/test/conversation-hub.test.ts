import assert from "node:assert/strict";
import { test } from "node:test";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub, type HubDelivery } from "../src/conversation/conversation-hub.js";
import type { NormalizedOutput, UnsequencedEvent } from "../src/conversation/normalize.js";
import type { ConversationEvent } from "../src/conversation/types.js";

const SID = "sid-1";
const ev = (event: UnsequencedEvent): NormalizedOutput => ({ type: "event", event });
const text = (i: number, pad = 0): NormalizedOutput =>
  ev({ kind: "assistant_block", messageId: `m${i}`, index: 0, block: "text", text: `t${i}` + "x".repeat(pad), at: i, sessionId: SID });
const call = (id: string, parent?: string): NormalizedOutput =>
  ev({ kind: "tool_call", toolUseId: id, name: "Bash", input: {}, at: 0, sessionId: SID, ...(parent ? { parentToolUseId: parent } : {}) });
const result = (id: string): NormalizedOutput => ev({ kind: "tool_result", toolUseId: id, content: "ok", isError: false, at: 0, sessionId: SID });
const ask = (id: string): NormalizedOutput =>
  ev({ kind: "ask", askId: id, type: "permission", toolName: "Bash", input: {}, at: 0, sessionId: SID });
const resolved = (id: string): NormalizedOutput =>
  ev({ kind: "ask_resolved", askId: id, decision: "allow", by: { kind: "desktop" }, at: 0, sessionId: SID });
const seqs = (es: { seq: number }[]) => es.map((e) => e.seq);

const mk = (log?: { maxEvents?: number; maxBytes?: number }, extra: { maxPageBytes?: number; maxBacklogEvents?: number } = {}) => {
  const budget = createBufferBudget({ epoch: "ep1", log: { maxEvents: 20_000, maxBytes: 64 * 1024 * 1024, ...log } });
  return { budget, hub: createConversationHub({ budget, now: () => 1, ...extra }) };
};

test("1 万件の session で latest は最新の 40 件だけを古い → 新しいの順で返す（頭からの再生が無い）", () => {
  const { hub } = mk();
  for (let i = 0; i < 10_000; i++) hub.push("s", text(i));
  const p = hub.page("s", { latest: true });
  assert.equal(p.events.length, 40);
  assert.deepEqual(seqs(p.events), Array.from({ length: 40 }, (_, i) => 9961 + i));
  assert.equal(p.headSeq, 10_000);
  assert.equal(p.oldestSeq, 9961);
  assert.equal(p.epoch, "ep1");
  assert.equal(p.hasOlder, true);
  assert.equal(p.truncatedBefore, false);
});

test("before を繰り返すと重ならず抜けずに始まりまで届き、最後に hasOlder = false", () => {
  const { hub } = mk();
  for (let i = 0; i < 10_000; i++) hub.push("s", text(i));
  const got: number[] = [];
  let p = hub.page("s", { latest: true });
  got.unshift(...seqs(p.events));
  let pages = 1;
  while (p.hasOlder) {
    p = hub.page("s", { before: p.oldestSeq! }, 40);
    got.unshift(...seqs(p.events));
    pages++;
  }
  assert.equal(pages, 250);
  assert.deepEqual(got, Array.from({ length: 10_000 }, (_, i) => i + 1));
  assert.equal(p.hasOlder, false);
  assert.equal(p.truncatedBefore, false);
});

test("buffer の捨てた境に当たると hasOlder = false・truncatedBefore = true", () => {
  const { hub } = mk({ maxEvents: 100 });
  for (let i = 0; i < 150; i++) hub.push("s", text(i));
  let p = hub.page("s", { latest: true }, 40);
  assert.equal(p.truncatedBefore, false);
  p = hub.page("s", { before: p.oldestSeq! }, 40);
  p = hub.page("s", { before: p.oldestSeq! }, 40);
  assert.equal(p.events.length, 20);
  assert.equal(p.oldestSeq, 51);
  assert.equal(p.hasOlder, false);
  assert.equal(p.truncatedBefore, true);
  // 境より前を問うても空で truncatedBefore
  const q = hub.page("s", { before: 51 }, 40);
  assert.deepEqual(q.events, []);
  assert.equal(q.truncatedBefore, true);
});

test("知らない session・空の頁", () => {
  const { hub } = mk();
  const p = hub.page("none", { latest: true });
  assert.deepEqual(p, { events: [], oldestSeq: null, headSeq: 0, epoch: "ep1", hasOlder: false, truncatedBefore: false, partial: [] });
});

test("道具の呼び出しと結果・問いと確定・subagent の親子の対を境で切らない（足りない側を取り足す）", () => {
  const { hub } = mk();
  for (let i = 0; i < 20; i++) hub.push("s", text(i)); // 1..20
  hub.push("s", call("parent")); // 21
  hub.push("s", ask("a1")); // 22
  for (let i = 0; i < 5; i++) hub.push("s", text(100 + i)); // 23..27
  hub.push("s", call("t1")); // 28
  hub.push("s", call("child", "parent")); // 29（親は 21）
  hub.push("s", result("t1")); // 30
  hub.push("s", resolved("a1")); // 31
  // limit 2 = [30, 31] → t1 の 28・a1 の 22 を足す → 22..31。広げた分の 29 の親 21 も足す
  const p = hub.page("s", { latest: true }, 2);
  assert.equal(p.oldestSeq, 21);
  assert.deepEqual(seqs(p.events), Array.from({ length: 11 }, (_, i) => 21 + i));
  assert.equal(p.hasOlder, true);
  // 対の無い頁は広げない
  const q = hub.page("s", { before: 21 }, 5);
  assert.deepEqual(seqs(q.events), [16, 17, 18, 19, 20]);
});

test("対の相手が limit + 50 より古い時は limit + 50 で切り hasOlder = true", () => {
  const { hub } = mk();
  hub.push("s", call("far")); // 1
  for (let i = 0; i < 100; i++) hub.push("s", text(i)); // 2..101
  hub.push("s", result("far")); // 102
  const p = hub.page("s", { latest: true }, 10);
  assert.equal(p.events.length, 60);
  assert.equal(p.oldestSeq, 43);
  assert.equal(p.hasOlder, true);
});

test("対の相手が buffer から捨てられていれば広げない", () => {
  const { hub } = mk({ maxEvents: 20 });
  hub.push("s", call("gone")); // 1（捨てられる）
  for (let i = 0; i < 30; i++) hub.push("s", text(i));
  hub.push("s", result("gone"));
  const p = hub.page("s", { latest: true }, 3);
  assert.equal(p.events.length, 3);
});

test("1 MiB を越える頁は古い方から切り詰め hasOlder = true", () => {
  const { hub } = mk();
  for (let i = 0; i < 40; i++) hub.push("s", text(i, 40 * 1024)); // 1 件 約 40 KiB × 40 = 約 1.6 MiB
  const p = hub.page("s", { latest: true });
  const bytes = Buffer.byteLength(JSON.stringify(p.events), "utf8");
  assert.ok(bytes <= 1024 * 1024, `${bytes}`);
  assert.ok(p.events.length < 40 && p.events.length > 20);
  assert.equal(p.events.at(-1)!.seq, 40);
  assert.equal(p.hasOlder, true);
});

test("partial は latest の頁に付き（before の頁には付かない）、確定すると消える", () => {
  const { hub } = mk();
  hub.push("s", text(0));
  const partial = (d: string): NormalizedOutput => ({ type: "partial", partial: { kind: "partial", sessionId: SID, messageId: "mp", index: 0, textDelta: d } });
  hub.push("s", [partial("Hel"), partial("lo")]);
  const p = hub.page("s", { latest: true });
  assert.deepEqual(p.partial, [{ kind: "partial", sessionId: SID, messageId: "mp", index: 0, textDelta: "Hello" }]);
  assert.equal(p.events.length, 1); // partial は数えない
  assert.deepEqual(hub.page("s", { before: 2 }).partial, []);
  hub.push("s", ev({ kind: "assistant_block", messageId: "mp", index: 0, block: "text", text: "Hello", at: 0, sessionId: SID }));
  assert.deepEqual(hub.page("s", { latest: true }).partial, []);
  hub.push("s", partial("x"));
  hub.push("s", ev({ kind: "turn_end", result: "success", at: 0, sessionId: SID }));
  assert.deepEqual(hub.partials("s"), []);
});

test("2 つの購読者が同じ live を受け、解除した後は受けない", () => {
  const { hub } = mk();
  for (let i = 0; i < 5; i++) hub.push("s", text(i));
  const a: HubDelivery[] = [];
  const b: HubDelivery[] = [];
  const offA = hub.subscribe("s", 5, "ep1", (x) => a.push(x));
  hub.subscribe("s", 5, "ep1", (x) => b.push(x));
  assert.equal(hub.subscribers("s"), 2);
  hub.push("s", text(5));
  hub.push("s", { type: "partial", partial: { kind: "partial", sessionId: SID, messageId: "m", index: 0, textDelta: "d" } });
  assert.deepEqual(a, b);
  assert.equal(a.length, 2);
  assert.equal((a[0] as ConversationEvent).seq, 6);
  assert.equal(a[1]!.kind, "partial");
  offA();
  hub.push("s", text(6));
  assert.equal(a.length, 2);
  assert.equal(b.length, 3);
  assert.equal(hub.subscribers("s"), 1);
});

test("after と headSeq の間の差分が buffer に在れば先に流し、頭からの再生はしない", () => {
  const { hub } = mk();
  for (let i = 0; i < 100; i++) hub.push("s", text(i));
  const got: HubDelivery[] = [];
  hub.subscribe("s", 97, "ep1", (x) => got.push(x));
  hub.push("s", text(100));
  assert.deepEqual(seqs(got as ConversationEvent[]), [98, 99, 100, 101]);
});

test("after が古い（捨てられた）・差分が大きすぎる・epoch が違う・after が先 の時は resync を送り、以降は live", () => {
  const { hub } = mk({ maxEvents: 50 }, { maxBacklogEvents: 30 });
  for (let i = 0; i < 100; i++) hub.push("s", text(i)); // 残り 51..100
  const cases: [number, string][] = [
    [10, "ep1"], // 捨てられた
    [60, "ep1"], // 40 件 > 30
    [95, "old-epoch"],
    [200, "ep1"],
  ];
  for (const [after, epoch] of cases) {
    const got: HubDelivery[] = [];
    const off = hub.subscribe("s", after, epoch, (x) => got.push(x));
    assert.equal(got.length, 1, `${after} ${epoch}`);
    assert.deepEqual(got[0], { kind: "resync", epoch: "ep1", seq: 100, at: 1, sessionId: SID });
    off();
  }
  // 境のすぐ後（50 = 51 から残る）なら差分を流せる…が 50 件 > 30 なので resync。75 なら流す
  const got: HubDelivery[] = [];
  hub.subscribe("s", 75, "ep1", (x) => got.push(x));
  assert.deepEqual(seqs(got as ConversationEvent[]), Array.from({ length: 25 }, (_, i) => 76 + i));
});

test("購読者の 1 つが投げても他は受ける", () => {
  const { hub } = mk();
  const got: HubDelivery[] = [];
  hub.subscribe("s", 0, "ep1", () => {
    throw new Error("x");
  });
  hub.subscribe("s", 0, "ep1", (x) => got.push(x));
  hub.push("s", text(0));
  assert.equal(got.length, 1);
});

test("rename: buffer・index・partials・購読者が新しい名前へ移り、購読者には resync が 1 つ届く。古い名前は空", () => {
  const { hub, budget } = mk();
  hub.push("a", [call("t1"), text(1), result("t1")]);
  hub.push("a", { type: "partial", partial: { kind: "partial", messageId: "m9", index: 0, block: "text", textDelta: "par", at: 0, sessionId: SID } } as NormalizedOutput);
  const got: HubDelivery[] = [];
  const off = hub.subscribe("a", 3, hub.epoch, (d) => got.push(d));
  budget.rename("a", "b");
  hub.rename("a", "b");
  assert.deepEqual(got.map((d) => d.kind), ["resync"]);
  assert.equal((got[0] as ConversationEvent).seq, 3);
  const p = hub.page("b", { latest: true }, 1);
  // 対（tool_call ↔ tool_result）の index も付いて来る（limit 1 でも tool_call を取り足す）
  assert.deepEqual(seqs(p.events), [1, 2, 3]);
  assert.equal(p.partial.length, 1);
  assert.equal(hub.page("a", { latest: true }).events.length, 0);
  assert.equal(hub.subscribers("a"), 0);
  assert.equal(hub.subscribers("b"), 1);
  hub.push("b", text(4));
  assert.equal(got.at(-1)?.kind, "assistant_block");
  off();
  assert.equal(hub.subscribers("b"), 0);
});

test("remove: index・partials を捨て、購読者に resync を送って外す。同じ名前で作り直すと seq は 1 から・古い対を引かない", () => {
  const { hub, budget } = mk();
  hub.push("a", [call("t1"), text(1)]);
  const got: HubDelivery[] = [];
  hub.subscribe("a", 2, hub.epoch, (d) => got.push(d));
  hub.remove("a");
  budget.remove("a");
  assert.deepEqual(got.map((d) => d.kind), ["resync"]);
  assert.equal(hub.subscribers("a"), 0);
  assert.equal(hub.partials("a").length, 0);
  const [e] = hub.push("a", text(5));
  assert.equal(e!.seq, 1);
  hub.push("a", result("t1"));
  // 古い index（t1 → seq 1）が残っていれば、seq 1 の text を対として取り足してしまう
  assert.deepEqual(seqs(hub.page("a", { latest: true }, 1).events), [2]);
  assert.equal(got.length, 1);
});
