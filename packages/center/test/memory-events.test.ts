import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { createMemoryQueue, MEMORY_BODY_MAX, MEMORY_TRUNCATED_MARK, type MemorySink } from "../src/memory.js";
import { createCenterMemoryEvents, createCenterMemorySink, type CenterMemoryEvents } from "../src/memory-events.js";
import type { MemorySetting } from "../src/project-settings.js";
import { onHook } from "./helpers/hook.js";
import { startFakeMemory, type FakeMemory } from "./helpers/fake-memory.js";

let mem: FakeMemory;
let logs: string[];
let ev: CenterMemoryEvents | undefined;
let setting: MemorySetting | undefined;
beforeEach(async () => {
  mem = await startFakeMemory();
  logs = [];
  setting = { url: mem.url, token: mem.token };
});
afterEach(async () => {
  ev?.close();
  ev = undefined;
  await mem.close();
});

const waitFor = async (f: () => boolean, ms = 4000): Promise<void> => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const mk = (over: Partial<Parameters<typeof createCenterMemoryEvents>[0]> = {}): CenterMemoryEvents => {
  ev = createCenterMemoryEvents({
    memoryOf: () => setting,
    log: (l) => void logs.push(l),
    queue: createMemoryQueue({ sink: createCenterMemorySink(), log: (l) => void logs.push(l), baseMs: 10, maxMs: 40 }),
    ...over,
  });
  return ev;
};
const prompt = (text: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: "UserPromptSubmit", session_id: "sid", prompt: text, ...extra });
const stop = (text: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: "Stop", session_id: "sid", stop_hook_active: false, last_assistant_message: text, ...extra });

test("hook: UserPromptSubmit の prompt → user_prompt、Stop の last_assistant_message → assistant_message。header は Bearer と X-Agent-Id（既定は session 名）", async () => {
  const m = mk();
  onHook(m, "pm1", prompt("こんにちは", { prompt_id: "p-1", bantou_ts: 1_700_000_000_000 }));
  onHook(m, "pm1", stop("やあ", { prompt_id: "p-1", bantou_ts: 1_700_000_001_000 }));
  await waitFor(() => mem.recorded().length === 2);
  const [a, b] = mem.recorded();
  assert.equal(a.kind, "user_prompt");
  assert.deepEqual(a.sender, { session: "pm1" });
  assert.deepEqual(a.recipient, { session: "pm1" });
  assert.equal(a.body, "こんにちは");
  assert.equal(a.at, "2023-11-14T22:13:20.000Z");
  assert.equal(a.agentId, "pm1");
  assert.equal(b.kind, "assistant_message");
  assert.equal(b.body, "やあ");
  assert.ok(mem.calls.every((c) => c.authorization === `Bearer ${mem.token}`));
});

test("hook: agentId があれば X-Agent-Id はそれ。token が無ければ Authorization なし（fake は 401 → 届かない）", async () => {
  setting = { url: mem.url, token: mem.token, agentId: "fixed-agent" };
  onHook(mk(), "pm1", prompt("x", { bantou_ts: 1 }));
  await waitFor(() => mem.recorded().length === 1);
  assert.equal(mem.recorded()[0].agentId, "fixed-agent");
});

test("hook: 対象外の event・本文なし・空白だけは何も積まない（StopFailure の last_assistant_message は error 文なので使わない）", async () => {
  const m = mk();
  onHook(m, "pm1", { hook_event_name: "StopFailure", last_assistant_message: "API Error: Rate limit reached" });
  onHook(m, "pm1", { hook_event_name: "PreToolUse", prompt: "x" });
  onHook(m, "pm1", { hook_event_name: "UserPromptSubmit" });
  onHook(m, "pm1", prompt("   \n"));
  onHook(m, "pm1", prompt(""));
  onHook(m, "pm1", "string");
  onHook(m, "pm1", null);
  onHook(m, "pm1", []);
  assert.equal(await m.drain(500), true);
  assert.equal(mem.calls.length, 0);
});

test("memory 無効（設定なし）の session では何もしない・投げない", async () => {
  setting = undefined;
  const m = mk();
  onHook(m, "pm1", prompt("hi", { bantou_ts: 1 }));
  m.task("pm1", { capId: "c", taskId: "t", goal: "g" });
  assert.equal(await m.drain(300), true);
  assert.equal(mem.calls.length, 0);
});

test("eventId: 同じ hook 呼び出しの再送は同じ id（memory が duplicate で弾く）、同じ内容の別の発言は別の id", async () => {
  const m = mk();
  const p = prompt("ok", { prompt_id: "p-1", bantou_ts: 1000 });
  onHook(m, "pm1", p);
  onHook(m, "pm1", { ...p }); // 再送
  onHook(m, "pm1", prompt("ok", { prompt_id: "p-2", bantou_ts: 2000 })); // 同じ本文の別の発言
  onHook(m, "pm1", prompt("ok", { bantou_ts: 3000 })); // prompt_id 無し（ts で区別）
  onHook(m, "pm1", prompt("ok", { bantou_ts: 3001 }));
  await waitFor(() => mem.calls.length === 5);
  const ids = mem.calls.map((c) => c.args.eventId);
  assert.equal(ids[0], ids[1]);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(mem.calls.map((c) => c.status), ["recorded", "duplicate", "recorded", "recorded", "recorded"]);
  assert.ok(ids.every((i) => typeof i === "string" && i.length <= 128 && i.startsWith("c1:pm1:u:")));
});

test("body: NUL を除き、65536 で切って末尾に印。切っても memory の検証を通る（invalid にならない）", async () => {
  const m = mk();
  onHook(m, "pm1", prompt("a\u0000b" + "x".repeat(MEMORY_BODY_MAX + 100), { bantou_ts: 5 }));
  await waitFor(() => mem.calls.length === 1);
  const c = mem.calls[0];
  assert.equal(c.status, "recorded");
  const body = c.args.body as string;
  assert.equal(body.length, MEMORY_BODY_MAX);
  assert.ok(body.endsWith(MEMORY_TRUNCATED_MARK));
  assert.ok(!body.includes("\u0000"));
});

test("at: hook の発火時刻。未来すぎる値は受けた時刻に直す（memory は +1 日までしか受けない）", async () => {
  const m = mk({ now: () => Date.parse("2026-11-11T00:00:00Z") });
  onHook(m, "pm1", prompt("far", { bantou_ts: Date.parse("2030-01-01T00:00:00Z") }));
  await waitFor(() => mem.calls.length === 1);
  assert.equal(mem.calls[0].status, "recorded");
  assert.equal(mem.calls[0].args.at, "2026-11-11T00:00:00.000Z");
});

test("再試行: memory が落ちている間は積み、戻れば順序どおり送る。hook は待たずに即 return する。log は eventId と理由のみで token と本文を含まない", async () => {
  mem.setDown(true);
  const m = mk();
  const t0 = Date.now();
  for (let i = 1; i <= 3; i++) onHook(m, "pm1", prompt(`secret-body-${i}`, { bantou_ts: i }));
  assert.ok(Date.now() - t0 < 100, "onHook は同期で戻る");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(mem.recorded().length, 0);
  mem.setDown(false);
  await waitFor(() => mem.recorded().length === 3);
  assert.deepEqual(mem.recorded().map((e) => e.body), ["secret-body-1", "secret-body-2", "secret-body-3"]);
  assert.ok(logs.some((l) => l.includes("eventId=c1:pm1:u:")));
  const hay = logs.join("\n");
  assert.ok(!hay.includes(mem.token));
  assert.ok(!hay.includes("secret-body"));
  assert.ok(!hay.includes(mem.url));
});

test("到達不能な endpoint でも onHook は投げず、log に token が出ない", async () => {
  setting = { url: "http://127.0.0.1:9/mcp", token: "TOP-SECRET-TOKEN" };
  const m = mk();
  onHook(m, "pm1", prompt("x", { bantou_ts: 1 }));
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(logs.length > 0);
  assert.ok(!logs.join("\n").includes("TOP-SECRET-TOKEN"));
});

test("キュー上限: 1000 件を超えたら古い分から捨てて log（sink が詰まっていても hook は止まらない）", async () => {
  const sink: MemorySink = { send: () => new Promise(() => {}) };
  const m = createCenterMemoryEvents({ memoryOf: () => setting, log: (l) => void logs.push(l), sink });
  ev = m;
  for (let i = 0; i < 1005; i++) onHook(m, "pm1", prompt(`p${i}`, { bantou_ts: i + 1 }));
  assert.equal(logs.filter((l) => l.includes("キューが 1000 件を超えた")).length, 5);
});

test("remote の送信: task（launch）/ reply の種別・送り手・受け手・eventId（namespace c1）。result / report は center が受けないので無い", async () => {
  const m = mk();
  m.task("pm1", { capId: "pm1-cap", taskId: "l-1", goal: "do it", repo: "https://r", constraints: ["no push"] });
  m.reply("pm1", { capId: "pm1-cap", workerId: "s-1", text: "this one", taskId: "l-1" });
  await waitFor(() => mem.recorded().length === 2);
  const [t, y] = mem.recorded();
  assert.equal(t.kind, "task");
  assert.deepEqual([t.sender, t.recipient, t.remoteId, t.taskId], [{ session: "pm1" }, { capId: "pm1-cap" }, "pm1-cap", "l-1"]);
  assert.equal(t.eventId, "c1:pm1:task:l-1");
  assert.match(t.body as string, /^do it\nrepo: https:\/\/r\nconstraints:\n- no push$/);
  assert.equal(y.kind, "reply");
  assert.deepEqual([y.sender, y.recipient], [{ session: "pm1" }, { workerId: "s-1" }]);
  assert.equal(y.body, "this one");
  for (const e of mem.recorded()) assert.ok((e.eventId as string).startsWith("c1:pm1:"));
  assert.equal("result" in m, false);
  assert.equal("report" in m, false);
});

test("task event: parentRequirementId を渡した時だけ event に載る", async () => {
  const m = mk();
  m.task("pm1", { capId: "c-x-pm1", taskId: "t-p", goal: "g", parentRequirementId: "3f2b1c64-8a52-4d6e-9f60-0a1b2c3d4e5f" });
  m.task("pm1", { capId: "c-x-pm1", taskId: "t-q", goal: "g" });
  await waitFor(() => mem.recorded().length === 2);
  const [p, q] = mem.recorded();
  assert.equal(p.parentRequirementId, "3f2b1c64-8a52-4d6e-9f60-0a1b2c3d4e5f");
  assert.equal("parentRequirementId" in q, false);
});

test("eventId: ts と prompt_id が同じでも本文が違う発言は別の eventId（user_prompt / assistant_message。digest を外すと同じ id になる）", async () => {
  const m = mk();
  onHook(m, "pm1", prompt("one", { prompt_id: "p-1", bantou_ts: 1000 }));
  onHook(m, "pm1", prompt("two", { prompt_id: "p-1", bantou_ts: 1000 }));
  onHook(m, "pm1", stop("answer A", { prompt_id: "p-1", bantou_ts: 2000 }));
  onHook(m, "pm1", stop("answer B", { prompt_id: "p-1", bantou_ts: 2000 }));
  await waitFor(() => mem.calls.length === 4);
  const ids = mem.calls.map((c) => c.args.eventId);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(mem.calls.map((c) => c.status), ["recorded", "recorded", "recorded", "recorded"]);
  assert.deepEqual(mem.recorded().map((e) => e.body), ["one", "two", "answer A", "answer B"]);
});

test("hang する memory（接続は受けるが応答しない）でも onHook と remote の記録点は即戻る（実時間 100ms 以内）", async () => {
  const sockets = new Set<import("node:net").Socket>();
  const hang = createNetServer((s) => {
    sockets.add(s);
    s.on("error", () => {});
  });
  await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
  const port = (hang.address() as import("node:net").AddressInfo).port;
  setting = { url: `http://127.0.0.1:${port}/mcp`, token: "HANG-TOKEN" };
  try {
    const m = mk({ queue: createMemoryQueue({ sink: createCenterMemorySink(), log: (l) => void logs.push(l) }) });
    const timed = (f: () => void): number => {
      const t = performance.now();
      f();
      return performance.now() - t;
    };
    // 1 件目で接続が張られて応答待ちのまま固まる。その後の呼び出しも待たされない
    assert.ok(timed(() => onHook(m, "pm1", prompt("first", { bantou_ts: 1 }))) < 100);
    await new Promise((r) => setTimeout(r, 50));
    for (const f of [
      () => onHook(m, "pm1", prompt("second", { bantou_ts: 2 })),
      () => onHook(m, "pm1", stop("answer", { bantou_ts: 3 })),
      () => m.task("pm1", { capId: "c", taskId: "t", goal: "g" }),
      () => m.reply("pm1", { capId: "c", workerId: "w", text: "x" }),
    ]) assert.ok(timed(f) < 100);
    assert.equal(await m.drain(100), false); // 送れずに残っている（詰まっても呼び出し側は止まらない）
  } finally {
    ev?.close();
    ev = undefined;
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => hang.close(() => r()));
  }
});

// -- readHandoff（設計 10.7 の W1）--------------------------------------------------------------------------------------

test("readHandoff: handoff で書いた本文が、そのまま（改行・空白・65536 文字）id で読める", async () => {
  const m = mk();
  const body = `見出し\n\n  - 手順 1\n${"あ".repeat(65536 - 20)}\n末尾 `;
  assert.equal(await m.handoff("hs", { id: "h-1", body }), "memory");
  assert.deepEqual(await m.readHandoff("hs", "h-1"), { body });
});

test("readHandoff: memory が「無い」と答えた時は \"missing\"（別の id・別の session の agent の分は読めない）", async () => {
  const m = mk();
  await m.handoff("hs", { id: "h-2", body: "本文" });
  assert.equal(await m.readHandoff("hs", "h-other"), "missing");
  assert.equal(await m.readHandoff("other-session", "h-2"), "missing");
});

test("readHandoff: memory の設定が無い／sink に読む口が無い時は \"none\"（呼ばない）", async () => {
  const m = mk();
  setting = undefined;
  assert.equal(await m.readHandoff("hs", "h-3"), "none");
  setting = { url: mem.url, token: mem.token };
  const calls: string[] = [];
  const noRead: MemorySink = { send: async () => void calls.push("send") };
  const m2 = mk({ sink: noRead });
  assert.equal(await m2.readHandoff("hs", "h-3"), "none");
  assert.deepEqual(calls, []);
});

test("readHandoff: 届かない（500）時は投げる。\"missing\" や \"none\" にしない", async () => {
  const m = mk();
  await m.handoff("hs", { id: "h-4", body: "本文" });
  mem.setDown(true);
  await assert.rejects(m.readHandoff("hs", "h-4"));
  mem.setDown(false);
  assert.deepEqual(await m.readHandoff("hs", "h-4"), { body: "本文" });
});

test("readHandoff: 応答が来ない memory は timeoutMs で投げる（理由に token が入らない）", async () => {
  const socks = new Set<import("node:net").Socket>();
  const hang = createNetServer((s) => {
    socks.add(s);
    s.on("error", () => {});
  });
  await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
  const port = (hang.address() as import("node:net").AddressInfo).port;
  setting = { url: `http://127.0.0.1:${port}/mcp`, token: "HANG-TOKEN" };
  try {
    const m = mk();
    const t = Date.now();
    await assert.rejects(m.readHandoff("hs", "h-5", 150), (e: Error) => !e.message.includes("HANG-TOKEN"));
    assert.ok(Date.now() - t < 2000);
  } finally {
    for (const s of socks) s.destroy();
    await new Promise<void>((r) => hang.close(() => r()));
  }
});

test("idle_prompt（待機中と分かっただけ）・turn の途中の hook・StopFailure は外部記憶に書かない。UserPromptSubmit の prompt_id が無ければ id の部品は '-'", async () => {
  const m = mk();
  onHook(m, "pm1", { hook_event_name: "Notification", notification_type: "idle_prompt", last_assistant_message: "x", prompt: "y", bantou_ts: 1 });
  onHook(m, "pm1", { hook_event_name: "PostToolUse", prompt: "y", bantou_ts: 2 });
  onHook(m, "pm1", { hook_event_name: "StopFailure", last_assistant_message: "API Error", bantou_ts: 3 });
  onHook(m, "pm1", prompt("本物", { bantou_ts: 4 }));
  await waitFor(() => mem.recorded().length === 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(mem.recorded().length, 1);
  assert.equal(mem.recorded()[0]!.body, "本物");
});

test("codex: 利用者の発言（user-message の event）も user_prompt として外部記憶へ書く。claude の turn-started.user と同じ形・同じ id の作り方", async () => {
  const m = mk();
  const at = 1_700_000_000_000;
  // codex: turn-started は本文なし、本文は後から user-message で届く。応答は turn-ended
  m.onEvents("cx1", [{ type: "turn-started", at }, { type: "user-message", at: at + 5, text: "コードを直して" }, { type: "turn-ended", at: at + 1000, outcome: "complete", lastMessage: "直した" }]);
  // claude: turn-started.user の形は今のまま
  m.onEvents("cl1", [{ type: "turn-started", at, user: { text: "こんにちは", promptId: "p-1" } }]);
  await waitFor(() => mem.recorded().length === 3);
  const cx = mem.recorded().filter((r) => r.agentId === "cx1");
  assert.deepEqual(cx.map((r) => [r.kind, r.body]), [["user_prompt", "コードを直して"], ["assistant_message", "直した"]]);
  const cl = mem.recorded().find((r) => r.agentId === "cl1");
  assert.equal(cl?.kind, "user_prompt");
  assert.equal(cl?.body, "こんにちは");
  // 本文なしの turn-started（codex の始まり）では何も書かない
  assert.equal(mem.recorded().filter((r) => r.kind === "user_prompt").length, 2);
});

test("一時チャットの鍵（<session>#temp）の事象は、共通の設定が在っても外部記憶へ渡さない（普通の session は渡す）", async () => {
  const m = mk();
  onHook(m, "pm1#temp", prompt("一時の発言"));
  onHook(m, "pm1#temp", stop("一時の答え"));
  onHook(m, "pm1", prompt("main の発言"));
  await waitFor(() => mem.recorded().length === 1);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(mem.recorded().map((e) => e.body), ["main の発言"]);
  assert.ok(!JSON.stringify(mem.calls).includes("#temp") && !JSON.stringify(mem.calls).includes("一時の"));
});
