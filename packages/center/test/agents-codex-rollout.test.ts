import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRolloutTail, findRollout, readFirstLine } from "../src/agents/codex/rollout-file.js";
import { createCommandLedger, createRolloutThread, parseRolloutLine, type RolloutFact } from "../src/agents/codex/rollout.js";
import { loadScene, sceneNames } from "./helpers/codex-replay.js";

const T0 = Date.parse("2026-01-02T03:04:05.000Z");
const stamp = (ms: number): string => new Date(T0 + ms).toISOString();
const line = (ms: number, type: string, payload: unknown, ordinal?: number): string => JSON.stringify({ timestamp: stamp(ms), ...(ordinal !== undefined ? { ordinal } : {}), type, payload });
const event = (ms: number, payload: unknown, ordinal?: number): string => line(ms, "event_msg", payload, ordinal);
const started = (ms: number, turn_id: string, ordinal?: number): string => event(ms, { type: "task_started", turn_id, model_context_window: 1000 }, ordinal);
const ended = (ms: number, turn_id: string, ordinal?: number): string => event(ms, { type: "task_complete", turn_id, last_agent_message: `end of ${turn_id}` }, ordinal);
const fact = (type: string, payload: unknown): RolloutFact | null | undefined => parseRolloutLine(line(0, type, payload))?.fact;
const types = (thread: ReturnType<typeof createRolloutThread>, lines: string[]): string[] => lines.flatMap((l) => thread.line(l, T0).events.map((e) => (e.type === "turn-ended" ? `ended ${e.lastMessage}` : e.type)));

// --- 行を読む ---------------------------------------------------------------------------------------------------------

test("行: turn の終わりは、完了・error（種類）・中断を分ける", () => {
  const end = (error?: unknown) => fact("event_msg", { type: "task_complete", turn_id: "t", last_agent_message: null, error });
  assert.deepEqual(fact("event_msg", { type: "task_complete", turn_id: "t", last_agent_message: "hi" }), { type: "turn-ended", turnId: "t", outcome: "complete", lastMessage: "hi" });
  assert.deepEqual(end({ message: "secret url", codex_error_info: "usage_limit_exceeded" }), { type: "turn-ended", turnId: "t", outcome: "error", lastMessage: null, errorKind: "usage_limit_exceeded" });
  assert.deepEqual(end({ codex_error_info: { http_connection_failed: { http_status_code: 401 } } }), { type: "turn-ended", turnId: "t", outcome: "error", lastMessage: null, errorKind: "http_connection_failed:401" });
  for (const info of [undefined, null, "", {}, [], 3]) assert.equal((end({ message: "m", codex_error_info: info }) as { errorKind?: string }).errorKind, "unknown");
  assert.deepEqual(fact("event_msg", { type: "turn_aborted", turn_id: "t", reason: "interrupted" }), { type: "turn-ended", turnId: "t", outcome: "aborted", lastMessage: null });
  assert.equal((fact("event_msg", { type: "task_complete", last_agent_message: " \n" }) as { lastMessage: unknown }).lastMessage, null);
});

test("行: 使用量は、info が null でも、枠だけでも読める", () => {
  const usage = (p: object) => fact("event_msg", { type: "token_count", ...p });
  assert.equal(usage({ info: null }), null);
  assert.equal(usage({ info: null, rate_limits: { primary: null, secondary: null } }), null);
  assert.deepEqual(usage({ info: { last_token_usage: { total_tokens: 12 }, total_token_usage: { total_tokens: 99 }, model_context_window: 100 } }), { type: "usage", usedTokens: 12, windowTokens: 100, limits: [] });
  assert.deepEqual(usage({ info: { last_token_usage: null } }), { type: "usage", usedTokens: null, windowTokens: null, limits: [] });
  const limits = { primary: { used_percent: 12.5, window_minutes: 300, resets_at: T0 / 1000 }, secondary: { used_percent: 3, window_minutes: 10080, resets_at: null } };
  assert.deepEqual(usage({ info: null, rate_limits: limits }), {
    type: "usage",
    usedTokens: null,
    windowTokens: null,
    limits: [
      { label: "5h", usedPercent: 12.5, resetsAt: stamp(0) },
      { label: "7d", usedPercent: 3, resetsAt: null },
    ],
  });
});

test("行: 発言の本文は、新しい形（item）と古い形（user_message）の両方を読む", () => {
  assert.deepEqual(fact("event_msg", { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "a" }, { type: "image", url: "x" }, { type: "text", text: "b" }] } }), { type: "user-message", text: "ab" });
  assert.deepEqual(fact("event_msg", { type: "user_message", message: "ab" }), { type: "user-message", text: "ab" });
});

test("行: 実物の行のどの項目が欠けても、別の型になっても、投げない", () => {
  const kinds = new Map<string, Record<string, unknown>>();
  for (const name of sceneNames()) {
    for (const f of loadScene(name).files) {
      for (const l of f.lines) {
        const p = l.payload as { type?: string; item?: { type?: string }; state?: object };
        kinds.set(`${l.type}/${p.type}/${p.item?.type}/${Object.keys(p.state ?? {})}`, l);
      }
    }
  }
  assert.ok(kinds.size > 20, `${kinds.size}`);
  let tried = 0;
  const feed = (l: unknown): void => {
    tried++;
    const text = JSON.stringify(l);
    const thread = createRolloutThread(0);
    const ledger = createCommandLedger();
    for (const f of thread.line(text, T0).facts) ledger.apply("a", f);
    ledger.count(() => ({ turnOpen: false, commandEnds: true }));
  };
  const mutate = (root: unknown, at: Record<string, unknown>): void => {
    for (const k of Object.keys(at)) {
      const was = at[k];
      for (const v of [undefined, null, 1, -1e300, "x", "", [], [null, 1, "x"], {}, { x: null }, true]) {
        at[k] = v;
        feed(root);
      }
      at[k] = was;
      if (typeof was === "object" && was !== null) mutate(root, was as Record<string, unknown>);
    }
  };
  for (const l of kinds.values()) mutate(l, l);
  for (const l of [null, 1, "x", [], {}, { type: "event_msg" }, { type: "event_msg", payload: { type: "from_the_future", x: 1 } }, { type: "from_the_future", payload: {} }]) feed(l);
  assert.ok(tried > 3000, `${tried}`);
  for (const l of ["", "{", '{"type":"event_msg","payload":{"type":"task_com', "\u0000", "null"]) {
    assert.equal(parseRolloutLine(l), null, l);
    assert.deepEqual(createRolloutThread(0).line(l, T0), { events: [], facts: [] });
  }
});

// --- 行の列 → event ---------------------------------------------------------------------------------------------------

test("列: 同じ turn の始まりと終わりは 1 回ずつ。追い越された turn の終わりで、今の turn を閉じない", () => {
  assert.deepEqual(types(createRolloutThread(0), [started(1, "a"), started(2, "a"), ended(3, "a"), ended(4, "a")]), ["turn-started", "ended end of a"]);
  const t = createRolloutThread(0);
  assert.deepEqual(types(t, [started(1, "a"), started(2, "b"), ended(3, "a")]), ["turn-started", "turn-started"]);
  assert.equal(t.turnOpen, true);
  assert.deepEqual(types(t, [ended(4, "b")]), ["ended end of b"]);
  assert.equal(t.turnOpen, false);
});

test("列: 始まりの行が読めなくても、終わりは出す。turn の id が無くても動く", () => {
  assert.deepEqual(types(createRolloutThread(0), ["{broken", ended(3, "a")]), ["ended end of a"]);
  assert.deepEqual(types(createRolloutThread(0), [event(1, { type: "task_started" }), event(2, { type: "task_complete", last_agent_message: "x" }), event(3, { type: "task_started" }), event(4, { type: "turn_aborted" })]), ["turn-started", "ended x", "turn-started", "ended null"]);
});

test("列: 起動より前の行は、使用量だけを読む", () => {
  const count = (ms: number, n: number): string => event(ms, { type: "token_count", info: { last_token_usage: { total_tokens: n }, model_context_window: 1000 } });
  const t = createRolloutThread(T0 + 10);
  assert.deepEqual(types(t, [started(1, "a"), count(2, 100), ended(3, "a"), started(4, "killed"), started(10, "b"), count(11, 250)]), ["usage", "turn-started", "usage"]);
  assert.deepEqual(t.usage, { type: "usage", at: T0 + 11, usedTokens: 250, windowTokens: 1000, percent: 25 });
});

test("列: 使用量の窓は、無ければ turn の始まりの行から取る。model も付く", () => {
  const t = createRolloutThread(0);
  for (const l of [started(1, "a"), line(2, "turn_context", { model: "m" }), event(3, { type: "token_count", info: { last_token_usage: { total_tokens: 333 } } })]) t.line(l, T0);
  assert.deepEqual(t.usage, { type: "usage", at: T0 + 3, usedTokens: 333, windowTokens: 1000, percent: 33.3, model: "m" });
});

test("列: subagent の記録の頭に在る、親の会話の写しを読まない", () => {
  const meta = (id: string, own?: number): unknown => ({ id, thread_source: "subagent", history_mode: "paginated", subagent_history_start_ordinal: own });
  const t = createRolloutThread(0);
  assert.deepEqual(types(t, [line(1, "session_meta", meta("kid", 4), 0), line(1, "session_meta", meta("parent"), 1), started(1, "parent's", 2), ended(1, "parent's", 3), started(2, "own", 4)]), ["turn-started"]);
  assert.equal(t.commandEnds, true);
});

test("列: file が置き換わって読み直しても、出した event をもう一度出さない", () => {
  const t = createRolloutThread(0);
  const before = [started(1, "a", 1), ended(5, "a", 2)];
  types(t, before);
  t.replaced();
  assert.deepEqual(types(t, [...before, started(5, "b", 3), ended(9, "b", 4)]), ["turn-started", "ended end of b"]);
});

// --- 裏の command -----------------------------------------------------------------------------------------------------

const ledgerOf = (...facts: RolloutFact[]) => {
  const l = createCommandLedger();
  for (const f of facts) l.apply("a", f);
  return (turnOpen = false, commandEnds = true): number | null => l.count(() => ({ turnOpen, commandEnds }));
};
const called: RolloutFact = { type: "command-called", callId: "c" };
const returned = (running: string | null): RolloutFact => ({ type: "call-returned", callId: "c", running });
const commandEnded = (processId: string | null): RolloutFact => ({ type: "command-ended", callId: "c", processId });
const sessions = (running: string[], gone: string[] = []): RolloutFact => ({ type: "command-sessions", running, gone });
const turnEnded: RolloutFact = { type: "turn-ended", turnId: "t", outcome: "aborted", lastMessage: null };

test("裏の command: 始まりと終わりの行から数える", () => {
  assert.equal(ledgerOf()(), 0);
  assert.equal(ledgerOf(called, commandEnded("7"), returned(null), turnEnded)(), 0);
  assert.equal(ledgerOf(called, returned("7"), sessions(["7"]), turnEnded)(), 1);
  assert.equal(ledgerOf(called, returned("7"), sessions(["7"]), turnEnded, commandEnded("7"))(), 0);
  assert.equal(ledgerOf(called, returned("7"), sessions([], ["7"]))(), 0);
  assert.equal(ledgerOf(sessions(["7", "8"]), sessions([], ["7"]))(), 1);
});

test("裏の command: 終わった後に遅れて届いた一覧で、数を戻さない。同じ番号が新しく始まれば数える", () => {
  assert.equal(ledgerOf(called, returned("7"), commandEnded("7"), sessions(["7"]))(), 0);
  assert.equal(ledgerOf(called, returned("7"), commandEnded("7"), called, returned("7"))(), 1);
});

test("裏の command: 中断で、終わったか分からない時は null。終わりの行か、次の応答で分かる", () => {
  const cut = [called, returned(null), turnEnded];
  assert.equal(ledgerOf(...cut)(), null);
  assert.equal(ledgerOf(called, turnEnded)(), null);
  assert.equal(ledgerOf(...cut, commandEnded("7"))(), 0);
  assert.equal(ledgerOf(...cut, sessions(["7"]), { type: "sampled" })(), 1);
  assert.equal(ledgerOf(...cut, { type: "sampled" })(), 0);
  assert.equal(ledgerOf(called, returned(null))(true), 0); // turn の間は、次の行で決まる
});

test("裏の command: 終わりの行を書かない古い形の会話は、turn の外では null", () => {
  const count = ledgerOf(called, returned("7"));
  assert.equal(count(true, false), 1);
  assert.equal(count(false, false), null);
  assert.equal(ledgerOf()(false, false), 0);
});

// --- file -------------------------------------------------------------------------------------------------------------

const tmp = (t: TestContext): string => {
  const d = mkdtempSync(join(tmpdir(), "codex-rollout-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test("file: 増えた分だけを読む。途中で切れた行（文字の途中も）は、続きが来てから 1 行にする", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  const tail = createRolloutTail(path);
  assert.deepEqual(await tail.read(), { ok: false, replaced: false, lines: [] }); // まだ無い
  const text = Buffer.from("一行目\n二行目\n");
  writeFileSync(path, text.subarray(0, 4));
  assert.deepEqual((await tail.read()).lines, []);
  appendFileSync(path, text.subarray(4, 14));
  assert.deepEqual((await tail.read()).lines, ["一行目"]);
  appendFileSync(path, text.subarray(14));
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["二行目"] });
  assert.deepEqual((await tail.read()).lines, []);
});

test("file: 置き換わった・縮んだ・消えて出来直した時は、頭から読む", async (t) => {
  const dir = tmp(t);
  const path = join(dir, "a.jsonl");
  writeFileSync(path, "1\n2\npart");
  const tail = createRolloutTail(path);
  assert.deepEqual((await tail.read()).lines, ["1", "2"]);
  writeFileSync(join(dir, "b"), "1\n2\nnew file, longer than before\n");
  renameSync(join(dir, "b"), path);
  assert.deepEqual(await tail.read(), { ok: true, replaced: true, lines: ["1", "2", "new file, longer than before"] });
  truncateSync(path, 2);
  assert.deepEqual(await tail.read(), { ok: true, replaced: true, lines: ["1"] });
  rmSync(path);
  assert.equal((await tail.read()).ok, false);
  writeFileSync(path, "again\n");
  assert.deepEqual((await tail.read()).lines, ["again"]);
});

test("file: 消えて、同じ inode のまま中身が変わって戻った時は、頭から読む（inode の再利用）", async (t) => {
  const dir = tmp(t);
  const path = join(dir, "a.jsonl");
  writeFileSync(path, "1\n2\n");
  const tail = createRolloutTail(path);
  assert.deepEqual((await tail.read()).lines, ["1", "2"]);
  renameSync(path, join(dir, "gone"));
  assert.equal((await tail.read()).ok, false);
  writeFileSync(join(dir, "gone"), "again\n"); // 同じ inode のまま作り直した形（消して作ると同じ番号が再び割り当たる事が在る）
  renameSync(join(dir, "gone"), path);
  assert.deepEqual((await tail.read()).lines, ["again"]);
});

test("file: 消えずに同じ inode のまま、読む前に中身が書き換わっていた時も、頭から読む", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  writeFileSync(path, "1\n2\n");
  const tail = createRolloutTail(path);
  assert.deepEqual((await tail.read()).lines, ["1", "2"]);
  writeFileSync(path, "aa\nbb\ncc\n"); // 同じ inode・大きさは前より大きい
  assert.deepEqual(await tail.read(), { ok: true, replaced: true, lines: ["aa", "bb", "cc"] });
});

test("file: 追記だけの時は、同じ行を 2 度返さない", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  writeFileSync(path, "1\n");
  const tail = createRolloutTail(path);
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["1"] });
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: [] });
  appendFileSync(path, "2\n");
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["2"] });
  appendFileSync(path, "3\n4\n");
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["3", "4"] });
  assert.deepEqual((await tail.read()).lines, []);
});

test("file: 長すぎる行は持たずに飛ばし、次の行から読む", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  const tail = createRolloutTail(path, { maxLineBytes: 10 });
  writeFileSync(path, `0123456789\n${"x".repeat(600_000)}`);
  assert.deepEqual((await tail.read()).lines, ["0123456789"]);
  appendFileSync(path, `${"x".repeat(50)}\nnext\n`);
  assert.deepEqual((await tail.read()).lines, ["next"]);
});

test("file: 大きい file を最初に読む時は、先頭の 1 行と末尾だけを読む", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`);
  writeFileSync(path, `${lines.join("\n")}\n`);
  const tail = createRolloutTail(path, { firstReadBytes: 25 });
  assert.deepEqual((await tail.read()).lines, ["line 0", "line 998", "line 999"]);
  appendFileSync(path, "more\n");
  assert.deepEqual((await tail.read()).lines, ["more"]);
  assert.equal(await readFirstLine(path), "line 0");
  writeFileSync(path, "not yet");
  assert.equal(await readFirstLine(path), null);
});

const A = "019b7ca9-8d38-7001-8000-000010000000"; // 作成 = T0
const put = (root: string, rel: string): string => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, "{}\n");
  return p;
};

test("file: 会話の id の前方一致で探す。やり直した会話は新しい方、違う会話が 2 つ当たれば決めない", async (t) => {
  const root = tmp(t);
  const find = (id: string, full = false, now = T0) => findRollout(root, id, now, full);
  assert.equal(await find(A), null);
  assert.equal(await find(A, true), null);
  const first = put(root, `2026/01/02/rollout-2026-01-02T03-04-05-${A}.jsonl`);
  for (const n of [`rollout-2026-01-02T03-04-05-${A}.jsonl.zst`, `rollout-2026-01-02T03-04-05-${A}.jsonl.tmp`, `x-${A}.jsonl`, "rollout-2026-01-02T03-04-06-019b7ca9-8d38-7002-8000-000020000000.jsonl"]) put(root, `2026/01/02/${n}`);
  assert.equal((await find(A.slice(0, 29)))?.path, first);
  assert.equal((await find(A.slice(0, 29)))?.threadId, A);
  const again = put(root, `2026/01/02/rollout-2026-01-02T03-05-00-${A}_019b7caa-0000-7009-8000-000000000000.jsonl`);
  assert.equal((await find(A))?.path, again);
  assert.equal(await find("019b7ca9-8d38-700"), null);
});

test("file: 在りそうな日（作成の日と今日の前後）に無ければ、全部の日を見た時だけ見つかる", async (t) => {
  const root = tmp(t);
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "/");
  const later = T0 + 100 * 86_400_000;
  const path = put(root, `${day(T0 + 50 * 86_400_000)}/rollout-2026-02-21T03-04-05-${A}.jsonl`);
  assert.equal(await findRollout(root, A, later, false), null);
  assert.equal((await findRollout(root, A, later, true))?.path, path);
  const today = put(root, `${day(later)}/rollout-2026-04-12T03-04-05-${A}_019b7caa-0000-7009-8000-000000000000.jsonl`);
  assert.equal((await findRollout(root, A, later, false))?.path, today);
  assert.ok(statSync(today).isFile());
});
