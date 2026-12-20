/**
 * C4: 1 万件の event を流した session の結合（GraphQL の conversationPage・conversation を schema ごと）。
 * event は hub に直接入れる（本物の claude・偽の claude は起こさない）。上限は既定（session ごと 2 MiB / 2000 件、全体 64 MiB）。
 * 確かめる事: buffer が上限の中・最新の頁だけ・購読の続き・before で buffer の始まりまで・seq の連続・作り直し後の resync・disk に本文が出ない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, subscribe, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createBufferBudget, BUFFER_BUDGET_MAX_BYTES, type BufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub, type ConversationHub } from "../src/conversation/conversation-hub.js";
import { EVENT_LOG_MAX_BYTES, EVENT_LOG_MAX_EVENTS } from "../src/conversation/event-log.js";
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";

const CENTER = fileURLToPath(new URL("../", import.meta.url));
const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-gql-conv-c4-"));
const STARTED = Date.now() - 1000;
after(() => rmSync(ROOT, { recursive: true, force: true }));

const MARK = "C4BODYMARK";
const TOTAL = 10_000;
const schema = buildSchema();

// center の今の姿（作り直しで差し替える）
let center: { budget: BufferBudget; hub: ConversationHub };
const makeCenter = (epoch: string) => {
  const budget = createBufferBudget({ epoch });
  center = { budget, hub: createConversationHub({ budget }) };
};
makeCenter("ep-c4-1");
const fakeSup = { send: () => false, interrupt: async () => ({ ok: true, response: {} }) } as unknown as ConversationSupervisor;
const conversationOf = (name: string) => (name === "s10k" ? { supervisor: fakeSup, hub: center.hub, budget: center.budget } : undefined);
const ctx = { services: { sessions: { conversationOf } }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;

const run = async (src: string, variableValues: Record<string, unknown> = {}) =>
  (await execute({ schema, document: parse(src), contextValue: ctx, variableValues })) as ExecutionResult<Record<string, any>>;
const PAGE = `query($s: String!, $b: Int, $l: Int) { conversationPage(session: $s, before: $b, limit: $l) { events { kind seq data } oldestSeq headSeq epoch hasOlder truncatedBefore } }`;
const SUB = `subscription($s: String!, $a: Int!, $e: String) { conversation(session: $s, after: $a, epoch: $e) { kind seq data } }`;
const sub = async (a: number, e: string) =>
  (await subscribe({ schema, document: parse(SUB), contextValue: ctx, variableValues: { s: "s10k", a, e } })) as AsyncIterableIterator<
    ExecutionResult<Record<string, any>>
  >;

// 1 件 約 1.2 KB。2000 件で 2 MiB を越えるので、byte と件数の両方の上限に掛かる大きさ
const body = "x".repeat(1100);
const pushN = (from: number, n: number) => {
  for (let i = from; i < from + n; i++)
    center.hub.push("s10k", {
      type: "event",
      event: { kind: "assistant_block", messageId: `m${i}`, index: 0, block: "text", text: `${MARK}-${i}-${body}`, at: i, sessionId: "SID" } as never,
    });
};

const assertContiguous = (seqs: number[], label: string) => {
  for (let i = 1; i < seqs.length; i++) assert.equal(seqs[i], seqs[i - 1]! + 1, `${label}: ${seqs[i - 1]} の次が ${seqs[i]}`);
};

let headAfter10k = 0;
const pagesSeqs: number[] = [];
const liveSeqs: number[] = [];
let firstPageOldest = 0;

test("1. 1 万件を流しても buffer は上限の中（session 2 MiB / 2000 件、全体 64 MiB）", () => {
  const t0 = Date.now();
  pushN(1, TOTAL);
  const log = center.budget.peek("s10k")!;
  headAfter10k = log.headSeq();
  assert.equal(headAfter10k, TOTAL);
  assert.ok(log.size() <= EVENT_LOG_MAX_EVENTS, `size ${log.size()}`);
  assert.ok(log.size() > 0);
  assert.ok(log.bytes() <= EVENT_LOG_MAX_BYTES, `bytes ${log.bytes()}`);
  assert.ok(center.budget.totalBytes() <= BUFFER_BUDGET_MAX_BYTES);
  assert.notEqual(log.droppedBefore(), null);
  assert.equal(log.oldestSeq(), TOTAL - log.size() + 1);
  console.log(`# c4: push ${TOTAL} 件 ${Date.now() - t0} ms, buffer ${log.size()} 件 ${log.bytes()} byte, oldestSeq ${log.oldestSeq()}`);
});

test("2. conversationPage（before 無し）は最新の N 件だけ（頭からの再生が無い）", async () => {
  const r = await run(PAGE, { s: "s10k", l: 50 });
  assert.equal(r.errors, undefined);
  const p = r.data!.conversationPage;
  assert.equal(p.events.length, 50);
  assert.equal(p.headSeq, TOTAL);
  assert.equal(p.events.at(-1).seq, TOTAL);
  assert.equal(p.events[0].seq, TOTAL - 49);
  assert.equal(p.oldestSeq, TOTAL - 49);
  assert.equal(p.hasOlder, true);
  assert.equal(p.epoch, "ep-c4-1");
  assertContiguous(p.events.map((e: any) => e.seq), "最新の頁");
  firstPageOldest = p.oldestSeq;
  pagesSeqs.push(...p.events.map((e: any) => e.seq));
});

test("3. conversation(after: headSeq, epoch) の後に足した event が重ならず抜けずに届く", async () => {
  const it = await sub(headAfter10k, "ep-c4-1");
  pushN(TOTAL + 1, 300);
  for (let i = 0; i < 300; i++) {
    const r = await it.next();
    assert.equal(r.done, false);
    assert.equal(r.value.errors, undefined);
    const c = r.value.data.conversation;
    assert.equal(c.kind, "assistant_block");
    liveSeqs.push(c.seq);
  }
  await it.return!();
  assert.equal(center.hub.subscribers("s10k"), 0);
  assert.deepEqual(liveSeqs, Array.from({ length: 300 }, (_, i) => headAfter10k + 1 + i));
});

test("4. before を繰り返すと buffer の始まりまで届き、最後に hasOlder = false・truncatedBefore = true", async () => {
  const log = center.budget.peek("s10k")!;
  let before = firstPageOldest;
  let last: any;
  let rounds = 0;
  for (;;) {
    const r = await run(PAGE, { s: "s10k", b: before, l: 200 });
    assert.equal(r.errors, undefined);
    last = r.data!.conversationPage;
    rounds++;
    assert.ok(rounds < 100, "終わらない");
    const seqs = last.events.map((e: any) => e.seq);
    assert.ok(seqs.length > 0 || !last.hasOlder);
    if (seqs.length > 0) {
      assert.equal(seqs.at(-1), before - 1, "頁の間に抜け・重なりが在る");
      assertContiguous(seqs, `before=${before}`);
      pagesSeqs.unshift(...seqs);
      before = last.oldestSeq;
    }
    if (!last.hasOlder) break;
  }
  assert.equal(last.hasOlder, false);
  assert.equal(last.truncatedBefore, true);
  assert.equal(pagesSeqs[0], log.oldestSeq(), "buffer の始まりに届いていない");
  // 1 万件の頭（seq 1）は残っていない
  assert.ok(pagesSeqs[0]! > 1);
});

test("5. 頁の間と購読の始めで seq が重ならず続く", () => {
  // 頁は 50 件の最新の頁の取得時点（head = 10000）まで、購読はその次から
  const all = [...pagesSeqs, ...liveSeqs];
  assert.equal(new Set(all).size, all.length, "重なりが在る");
  assertContiguous(all, "頁 + 購読");
  assert.equal(all.at(-1), TOTAL + 300);
});

test("6. center を作り直した後、古い epoch と cursor で購読すると resync、buffer は空から", async () => {
  makeCenter("ep-c4-2");
  const p = (await run(PAGE, { s: "s10k" })).data!.conversationPage;
  assert.deepEqual([p.events.length, p.headSeq, p.oldestSeq, p.hasOlder, p.truncatedBefore, p.epoch], [0, 0, null, false, false, "ep-c4-2"]);
  const it = await sub(TOTAL + 300, "ep-c4-1");
  const r1 = await it.next();
  assert.equal(r1.value.errors, undefined);
  assert.equal(r1.value.data.conversation.kind, "resync");
  assert.equal(r1.value.data.conversation.data.epoch, "ep-c4-2");
  pushN(1, 1);
  const r2 = await it.next();
  assert.equal(r2.value.data.conversation.seq, 1, "新しい buffer は seq 1 から");
  await it.return!();
  assert.equal(center.budget.peek("s10k")!.size(), 1);
});

test("7. disk に会話の本文の file が出来ない", () => {
  assert.deepEqual(readdirSync(ROOT), []);
  // 並んで流れる他の test が作る、読めない file・走査の間に消える file は飛ばす（この test の会話の本文ではない）
  const holdsMark = (p: string): boolean => {
    try {
      return readFileSync(p).includes(MARK);
    } catch (e) {
      const c = (e as NodeJS.ErrnoException).code;
      if (c === "ENOENT" || c === "EACCES" || c === "EPERM") return false;
      throw e;
    }
  };
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const p = join(dir, name);
      // 走査の間に消える一時 file（agents.json.<pid>.<id>.tmp など）は飛ばす
      let st;
      try {
        st = statSync(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
      if (st.isDirectory()) walk(p);
      else if (st.mtimeMs >= STARTED && st.size < 64 * 1024 * 1024 && holdsMark(p) && !p.endsWith("graphql-conversation-c4.test.ts"))
        hits.push(p);
    }
  };
  walk(CENTER);
  assert.deepEqual(hits, []);
});
