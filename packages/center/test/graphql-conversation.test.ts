/**
 * C1: 会話の表示の GraphQL（conversationPage・conversation・sendMessage・interrupt）を schema ごと結合で確かめる。
 * 偽の claude（fixtures/fake-claude-supervisor.mjs）と supervisor・hub を sessions.conversationOf の形で渡す。本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, subscribe, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub, type ConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createConversationSupervisor } from "./helpers/claude-conversation.js";
import type { BufferBudget } from "../src/conversation/buffer-budget.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-gql-conv-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops) await s();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const schema = buildSchema();
const budget = createBufferBudget({ epoch: "ep1" });
const hub = createConversationHub({ budget });
const sups = new Map<string, ConversationSupervisor>();
const conversationOf = (name: string): { supervisor: ConversationSupervisor; hub: ConversationHub; budget: BufferBudget } | undefined => {
  const s = sups.get(name);
  return s ? { supervisor: s, hub, budget } : undefined;
};
const ctx = { services: { sessions: { conversationOf } }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;

const run = async (src: string, variableValues: Record<string, unknown> = {}) =>
  (await execute({ schema, document: parse(src), contextValue: ctx, variableValues })) as ExecutionResult<Record<string, any>>;

const PAGE = `query($s: String!, $b: Int, $l: Int) { conversationPage(session: $s, before: $b, limit: $l) { events { kind seq at sessionId data } oldestSeq headSeq epoch hasOlder truncatedBefore partial { messageId } } }`;

// 発言 1 つで 1 turn 返す偽の claude を "sess" に、200 件超の event を持つだけの "big" に
const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
const sup = createConversationSupervisor({ session: "sess", guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env } });
stops.push(() => sup.stop());
sups.set("sess", sup);
sups.set("big", { send: () => false, interrupt: async () => ({ ok: true, response: {} }) } as unknown as ConversationSupervisor);
for (let i = 0; i < 250; i++)
  hub.push("big", { type: "event", event: { kind: "assistant_block", messageId: `m${i}`, index: 0, block: "text", text: `t${i}`, at: i, sessionId: "SID" } as never });

test("sendMessage → subscription に user_message と応答が流れ、conversationPage にも残る", async () => {
  assert.deepEqual(await sup.start(), { ok: true });
  const first = await run(PAGE, { s: "sess" });
  assert.equal(first.errors, undefined);
  const head = first.data!.conversationPage.headSeq as number;
  assert.equal(first.data!.conversationPage.epoch, "ep1");
  const it = (await subscribe({
    schema,
    document: parse(`subscription($s: String!, $a: Int!, $e: String) { conversation(session: $s, after: $a, epoch: $e) { kind seq sessionId data } }`),
    contextValue: ctx,
    variableValues: { s: "sess", a: head, e: "ep1" },
  })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  assert.equal(typeof it[Symbol.asyncIterator], "function");
  const got: { kind: string; seq: number | null; data: any }[] = [];
  const reading = (async () => {
    for await (const r of it) {
      assert.equal(r.errors, undefined);
      got.push(r.data!.conversation);
      if (r.data!.conversation.kind === "turn_end") break;
    }
  })();
  const sent = await run(`mutation($s: String!, $t: String!) { sendMessage(session: $s, text: $t) { result } }`, { s: "sess", t: "hello" });
  assert.equal(sent.errors, undefined);
  assert.equal(sent.data!.sendMessage.result, "ok");
  await reading;
  const um = got.find((e) => e.kind === "user_message");
  assert.ok(um, `kinds: ${got.map((e) => e.kind).join(",")}`);
  assert.equal(um!.data.text, "hello");
  assert.deepEqual(um!.data.from, { kind: "desktop", id: "d1" });
  assert.ok(got.every((e) => e.kind === "partial" || (e.seq as number) > head));
  const page = await run(PAGE, { s: "sess" });
  assert.ok(page.data!.conversationPage.events.some((e: any) => e.kind === "user_message"));
  assert.equal(page.data!.conversationPage.headSeq, got.filter((e) => e.kind !== "partial").at(-1)!.seq);
});

test("interrupt が偽の claude に届き true", async () => {
  const r = await run(`mutation($s: String!) { interrupt(session: $s) }`, { s: "sess" });
  assert.equal(r.errors, undefined);
  assert.equal(r.data!.interrupt, true);
});

test("conversationPage: limit は 200 に丸まり、既定は 40、before で古い頁", async () => {
  const big = await run(PAGE, { s: "big", l: 1000 });
  assert.equal(big.errors, undefined);
  const p = big.data!.conversationPage;
  assert.equal(p.events.length, 200);
  assert.equal(p.headSeq, 250);
  assert.equal(p.oldestSeq, 51);
  assert.equal(p.hasOlder, true);
  const def = await run(PAGE, { s: "big" });
  assert.equal(def.data!.conversationPage.events.length, 40);
  assert.equal(def.data!.conversationPage.oldestSeq, 211);
  const older = await run(PAGE, { s: "big", b: 211, l: 40 });
  const o = older.data!.conversationPage;
  assert.deepEqual([o.events[0].seq, o.events.at(-1).seq], [171, 210]);
  assert.ok(o.events.every((e: any, i: number) => i === 0 || e.seq > o.events[i - 1].seq));
  const oldest = await run(PAGE, { s: "big", b: 11, l: 40 });
  assert.equal(oldest.data!.conversationPage.events.length, 10);
  assert.equal(oldest.data!.conversationPage.hasOlder, false);
});

test("購読: epoch が違えば最初に resync、閉じずに live が続く", async () => {
  const it = (await subscribe({
    schema,
    document: parse(`subscription { conversation(session: "big", after: 5, epoch: "old") { kind seq data } }`),
    contextValue: ctx,
  })) as AsyncIterableIterator<ExecutionResult<Record<string, any>>>;
  const r1 = await it.next();
  assert.equal(r1.value.data.conversation.kind, "resync");
  assert.equal(r1.value.data.conversation.data.epoch, "ep1");
  hub.push("big", { type: "event", event: { kind: "assistant_block", messageId: "live", index: 0, block: "text", text: "live", at: 0, sessionId: "SID" } as never });
  const r2 = await it.next();
  assert.equal(r2.done, false);
  assert.equal(r2.value.data.conversation.kind, "assistant_block");
  assert.equal(r2.value.data.conversation.seq, 251);
  await it.return!();
  assert.equal(hub.subscribers("big"), 0);
});

test("会話の表示でない session: 頁は空、発言・interrupt・購読は理由つきで断る", async () => {
  const p = await run(PAGE, { s: "term" });
  assert.equal(p.errors, undefined);
  assert.deepEqual({ ...p.data!.conversationPage }, { events: [], oldestSeq: null, headSeq: 0, epoch: "", hasOlder: false, truncatedBefore: false, partial: [] });
  const m = await run(`mutation { sendMessage(session: "term", text: "x") { result } }`);
  assert.equal(m.errors?.[0]?.extensions?.code, "OPERATION_FAILED");
  assert.equal(m.errors?.[0]?.extensions?.reason, "not_conversation");
  const i = await run(`mutation { interrupt(session: "term") }`);
  assert.equal(i.errors?.[0]?.extensions?.reason, "not_conversation");
  const s = (await subscribe({ schema, document: parse(`subscription { conversation(session: "term", after: 0) { kind } }`), contextValue: ctx })) as ExecutionResult;
  assert.equal(s.errors?.[0]?.extensions?.reason, "not_conversation");
  const a = await run(`mutation { sendMessage(session: "sess", text: "x", attachmentIds: ["a"]) { result } }`);
  assert.equal(a.errors?.[0]?.extensions?.code, "BAD_USER_INPUT");
});

test("B12: 起動の直後（最初の turn の前）の sendMessage は locked、最初の turn の後は ok", async () => {
  const lsup = createConversationSupervisor({ session: "lock", guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env }, firstMessage: { text: "起動の指示" } });
  stops.push(() => lsup.stop());
  sups.set("lock", lsup);
  const starting = lsup.start();
  const m1 = await run(`mutation { sendMessage(session: "lock", text: "早すぎる") { result } }`);
  assert.equal(m1.errors, undefined);
  assert.equal(m1.data!.sendMessage.result, "locked");
  assert.deepEqual(await starting, { ok: true });
  assert.equal(lsup.inputLocked, false);
  const m2 = await run(`mutation { sendMessage(session: "lock", text: "続き") { result } }`);
  assert.equal(m2.data!.sendMessage.result, "ok");
  const users = hub.page("lock", { latest: true }, 200).events.filter((e) => e.kind === "user_message").map((e) => (e as any).text);
  assert.deepEqual(users, ["起動の指示", "続き"]);
});

test("D20: 一時チャットで断った「/」の発言の文は「text: 」で始まらない", async () => {
  const reason = "「/model」は一時チャットでは使えない";
  const conv = (name: string) => conversationOf(name === "sess#temp" ? "sess" : name);
  const tctx = { services: { sessions: { conversationOf: conv, temp: { checkUserText: () => ({ ok: false, reason }) } } }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
  const r = (await execute({ schema, document: parse(`mutation { sendMessage(session: "sess#temp", text: "/model") { result } }`), contextValue: tctx })) as ExecutionResult;
  assert.equal(r.errors?.[0]?.extensions?.code, "BAD_USER_INPUT");
  assert.equal(r.errors?.[0]?.message, reason);
});
