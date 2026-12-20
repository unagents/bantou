import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { reduceActivity, viewOf, type ActivityState } from "../src/agents/activity.js";
import { createCodexMerge, MISMATCH_GRACE_MS, PLAN_ENTER_GRACE_MS } from "../src/agents/codex/merge.js";
import { parseCodexOsc } from "../src/agents/codex/osc.js";
import { createCodexSignals } from "../src/agents/codex/signals.js";
import type { AgentEvent } from "../src/agents/types.js";
import { brief, loadScene, replay, sceneNames, type CodexScene, type Replayed } from "./helpers/codex-replay.js";
import { waitUntil } from "./helpers/wait-until.js";

// --- 実物の場面（材料は test/fixtures/codex）---------------------------------------------------------------------------

const START = "ready | background 0/0 | conversation A | turn-started";
const PLAIN = 'turn-ended complete "plain answer"';
/** 場面ごとの event の列。使用量は使った数だけ、会話の id は出た順に A・B と書く。 */
const SCENES: Record<string, string> = {
  turn: `${START} | usage 1034 | usage 1234 | turn-ended complete "turn answer" | turn-started | ${PLAIN}`,
  "permission-allow": `${START} | awaiting-user permission | awaiting-cleared | usage 1034 | usage 1234 | turn-ended complete "perm answer"`,
  "permission-deny": `${START} | awaiting-user permission | awaiting-cleared | usage 1034 | turn-ended aborted null | turn-started | usage 1234 | ${PLAIN}`,
  question: `${START} | awaiting-user question | awaiting-cleared | usage 1034 | usage 1234 | turn-ended complete "ask answer"`,
  // 計画の後の「実行するか」の選択は、端末の列には done と出る。貼り付けて Enter を送ると、実行を選んでしまう
  plan: `${START} | usage 1234 | turn-ended complete null | awaiting-user plan | turn-started | turn-ended complete "<proposed_plan>\\n# Plan\\n- step one\\n</proposed_plan>"`,
  interrupt: `${START} | turn-ended aborted null`,
  "error-429": `${START} | turn-ended error response_too_many_failed_attempts:429`,
  "error-401": `${START} | turn-ended error http_connection_failed:401`,
  "error-limit": `${START} | turn-ended error usage_limit_exceeded`,
  background: `${START} | usage 1034 | background 0/1 | usage 1234 | turn-ended complete "bg answer" | background 0/0 | turn-started | ${PLAIN}`,
  // 待っている command を中断すると、command は裏で動き続ける。終わりの行が出るまで数は分からない
  "background-interrupt": `${START} | usage 1034 | background 0/null | turn-ended aborted null | background 0/0 | turn-started | usage 1234 | ${PLAIN}`,
  "background-compact": `${START} | usage 1034 | background 0/1 | usage 1234 | turn-ended complete "bg answer" | turn-started | usage 7345 | turn-ended complete null | background 0/0`,
  subagent: `${START} | usage 1034 | background 1/0 | usage 1234 | turn-ended complete "spawn answer" | background 0/0 | turn-started | ${PLAIN}`,
  "subagent-background": `${START} | usage 1034 | background 1/0 | usage 1234 | turn-ended complete "spawnbg answer" | background 1/1 | background 0/1 | background 0/0`,
  "subagent-v2": `${START} | usage 1034 | background 1/0 | background 0/0 | background 1/0 | usage 1234 | turn-ended complete "v2 answer" | background 0/0`,
  "subagent-view": `${START} | usage 1034 | background 1/0 | usage 1234 | turn-ended complete "spawn answer" | background 0/0`,
  compact: `${START} | usage 250034 | turn-ended complete "full answer" | turn-started | usage 7253 | turn-ended complete null | turn-started | usage 1234 | ${PLAIN}`,
  "compact-auto": `${START} | usage 250034 | turn-ended complete "full answer" | turn-started | usage 7266 | usage 1234 | ${PLAIN}`,
  new: `${START} | usage 1234 | ${PLAIN} | conversation B | usage null | turn-started | usage 1034 | usage 1234 | turn-ended complete "turn answer"`,
  // 前の会話の裏の command は、/new の後も動き続ける
  "new-background": `${START} | usage 1034 | background 0/1 | usage 1234 | turn-ended complete "bg answer" | background 0/0 | conversation B | usage null | turn-started | usage 1234 | ${PLAIN}`,
  // 前の発言に戻ってやり直すと、同じ会話の id の新しい file に続く
  rewind: `${START} | usage 1234 | ${PLAIN} | turn-started | ${PLAIN} | turn-started | ${PLAIN}`,
  queue: `${START} | usage 1234 | turn-ended complete "short answer" | turn-started | ${PLAIN}`,
  shell: `${START} | usage 1234 | ${PLAIN} | turn-started | turn-ended complete null`,
  quit: `${START} | usage 1234 | ${PLAIN}`,
  trust: `screen-block trust startup/trust | screen-block-closed trust startup/trust | ${START} | usage 1234 | ${PLAIN}`,
  update: "screen-block update startup/update | screen-block-closed update startup/update | ready | background 0/0",
  resume: `ready | background 0/0 | conversation A | usage 1234 | turn-started | ${PLAIN}`,
  switch: `${START} | usage 1234 | ${PLAIN} | conversation B | usage null | usage 1234 | turn-started | usage 1034 | usage 1234 | turn-ended complete "turn answer"`,
  "no-login": "",
};

const named = (r: Replayed): string => {
  const ids = [...new Set(r.events.flatMap((e) => (e.type === "conversation" ? [e.conversationId] : [])))];
  return r.briefs.filter((b) => b !== "user-message").map((b) => ids.reduce((s, id, i) => s.replace(id, "ABC"[i]!), b).replace(/^usage (\w+)\/.*/, "usage $1")).join(" | ");
};
/** b が、a から途中の状態を抜いただけの列か（行き来が増えていない）。 */
const skips = (a: string[], b: string[]): boolean => {
  let i = 0;
  for (const s of b) {
    while (i < a.length && a[i] !== s) i++;
    if (i++ >= a.length) return false;
  }
  return true;
};

test("場面: 材料の全部に、event の列の期待がある", () => {
  assert.deepEqual(sceneNames(), Object.keys(SCENES).sort());
  for (const n of sceneNames()) assert.equal(loadScene(n).codex, "codex-cli 0.174.0");
});

for (const [name, expected] of Object.entries(SCENES)) {
  test(`場面 ${name}: event の列`, async () => {
    const r = await replay(loadScene(name));
    assert.equal(named(r), expected);
    assert.deepEqual(r.logs, []);
    for (let i = 1; i < r.events.length; i++) assert.ok(r.events[i]!.at >= r.events[i - 1]!.at, "at が戻らない");
  });

  test(`場面 ${name}: 端末と記録のどちらが遅れても、どこで分かれて届いても、作業状態が行き来しない`, async () => {
    const scene = loadScene(name);
    const base = await replay(scene);
    const turns = (r: Replayed): string[] => r.briefs.filter((b) => /^(turn-|conversation|unknown|screen-block)/.test(b));
    for (const v of [{ phase: 70 }, { phase: 150 }, { split: 1 }, { split: 11 }, { recordDelay: 500 }, { recordDelay: 1400 }, { ttyDelay: 500 }, { ttyDelay: 1400 }]) {
      const r = await replay(scene, v);
      const label = `${JSON.stringify(v)}: ${r.activity.join(" > ")}`;
      assert.deepEqual(turns(r), turns(base), label);
      assert.ok(skips(base.activity, r.activity), `${label}（元: ${base.activity.join(" > ")}）`);
      assert.equal(r.activity.at(-1), base.activity.at(-1), label);
      assert.deepEqual(r.background, base.background, label);
    }
  });
}

test("場面: 許可待ちと質問の間は needs-input。答えると working に戻り、終わると idle", async () => {
  for (const n of ["permission-allow", "question"]) assert.deepEqual((await replay(loadScene(n))).activity, ["unknown", "idle", "working", "needs-input", "working", "idle"], n);
  assert.deepEqual((await replay(loadScene("plan"))).activity, ["unknown", "idle", "working", "needs-input", "working", "idle"]);
});

test("場面: 記録が 2.1 秒遅れても（負荷が高い時の実測）、分からないと言わない", async () => {
  for (const n of ["turn", "permission-deny", "background", "error-401"]) {
    const r = await replay(loadScene(n), { recordDelay: 2100 });
    assert.ok(!r.briefs.some((b) => b.startsWith("unknown")), `${n}: ${r.briefs.join(" | ")}`);
    assert.equal(r.activity.at(-1), "idle", n);
  }
});

test("場面: 会話の id を渡した再開でも同じ。題名が出なくても結べる", async () => {
  const scene = loadScene("resume");
  const conversationId = /rollout-.{19}-(.{36})/.exec(scene.files[0]!.path)![1]!;
  // id が先に分かるので、画面が出る前に結べる
  const expected = `conversation A | usage 1234 | ready | background 0/0 | turn-started | ${PLAIN}`;
  assert.equal(named(await replay(scene, { conversationId })), expected);
  assert.equal(named(await replay(scene, { conversationId, tty: (s) => s.replace(/\x1b\]0;[^\x07]*\x07/g, "") })), expected);
});

test("場面: 渡した指示が記録に出たら、prompt-delivered を 1 回出す。同じでなければ出さない", async () => {
  const count = async (prompt: string): Promise<number> => (await replay(loadScene("turn"), { prompt })).briefs.filter((b) => b === "prompt-delivered").length;
  assert.equal(await count(" T-turn go\n"), 1);
  assert.equal(await count("T-turn"), 0);
});

// --- 読めない時は「分からない」 ---------------------------------------------------------------------------------------

const renamed = (from: string) => (l: Record<string, unknown>): string => JSON.stringify(l).replaceAll(`"${from}"`, '"from_the_future"');
const noOsc = (s: string): string => s.replaceAll("]7501;", "]7599;");

test("読めない時: turn の始まりと終わりの行の形が変わったら、待機中ではなく unknown", async () => {
  const r = await replay(loadScene("subagent"), { line: (l) => renamed("task_started")(JSON.parse(renamed("task_complete")(l)) as typeof l) });
  assert.deepEqual(r.activity, ["unknown", "idle", "unknown"]);
  assert.ok(r.briefs.includes("unknown no-turn"));
  assert.equal(r.logs.length, 1);
  assert.doesNotMatch(r.logs.join(), /answer|T-/);
});

test("読めない時: 終わりの行の形だけが変わったら、作業中のままにせず unknown。次の turn でまた分かる", async () => {
  const r = await replay(loadScene("background"), { line: renamed("task_complete") });
  assert.deepEqual(r.activity, ["unknown", "idle", "working", "unknown", "working", "unknown"]);
  assert.equal(r.logs.length, 1);
});

test("読めない時: 全部の行が壊れている・記録が出来ない・題名に id が無い時も unknown", async () => {
  for (const opts of [{ line: () => "{broken" }, { line: () => null }, { tty: (s: string) => s.replaceAll(" | ", " / x") }]) assert.deepEqual((await replay(loadScene("background"), opts)).activity, ["unknown", "idle", "unknown"], JSON.stringify(Object.keys(opts)));
});

test("読めない時: 分からない間の許可待ちは出し、済んだら unknown に戻る", async () => {
  const r = await replay(loadScene("permission-allow"), { line: () => null });
  assert.deepEqual(r.activity, ["unknown", "idle", "needs-input", "unknown"]);
  assert.ok(!r.briefs.includes("awaiting-cleared")); // 出すと待機中に見える
});

test("読めない時: 端末の状態の列が出なくても、記録だけで turn が分かる。何も出なければ event は無い", async () => {
  assert.deepEqual((await replay(loadScene("turn"), { tty: noOsc })).activity, ["unknown", "working", "idle", "working", "idle"]);
  assert.deepEqual((await replay(loadScene("turn"), { tty: () => "" })).briefs, []);
});

test("知らない行が混ざっても、event の列は変わらない", async () => {
  const noisy = (l: Record<string, unknown>): string => [JSON.stringify(l), "{broken", "", JSON.stringify({ timestamp: l.timestamp, type: "event_msg", payload: { type: "from_the_future", turn_id: "x" } }), '{"type":7}', "null"].join("\n");
  for (const n of ["turn", "subagent-background", "rewind"]) assert.equal(named(await replay(loadScene(n), { line: noisy })), SCENES[n], n);
});

// --- 端末と記録の合わせ方 ---------------------------------------------------------------------------------------------

const T0 = 1_000_000;
/** merge に 1 つずつ渡し、出た event と作業状態を見る。 */
function merged() {
  const m = createCodexMerge();
  let state: ActivityState | null = null;
  const apply = (es: AgentEvent[]): string => {
    state = reduceActivity(state, es, T0).state;
    return es.map(brief).join(" | ");
  };
  return {
    osc: (body: string, at = 0) => apply(m.screen(parseCodexOsc(`7501;${body}`)!, T0 + at)),
    started: (at = 0) => apply(m.record({ type: "turn-started", at: T0 + at })),
    ended: (at = 0) => apply(m.record({ type: "turn-ended", at: T0 + at, outcome: "complete", lastMessage: "x" })),
    background: (subagents: number | null, tasks: number | null, at = 0) => apply(m.background({ subagents, tasks }, T0 + at)),
    check: (at: number, view: "same" | "subagent" | "other" = "same") => m.check(T0 + at, view),
    activity: () => viewOf(state).activity,
  };
}
const ENDED = 'turn-ended complete "x"';

test("合わせ方: done の後に入力して idle に戻っても、event は出ない。idle で turn を終わらせない", () => {
  const m = merged();
  m.osc("state=idle");
  m.started(1);
  assert.equal(m.osc("state=working", 2), "");
  assert.equal(m.osc("state=idle", 3), "");
  assert.equal(m.activity(), "working");
  assert.equal(m.ended(4), ENDED);
  assert.equal(m.osc("state=done", 5), "");
  assert.equal(m.osc("state=idle", 6), "");
  assert.equal(m.activity(), "idle");
});

test("合わせ方: 許可待ちが記録の turn より先に届いても、needs-input のまま動かない", () => {
  const m = merged();
  assert.equal(m.osc("state=blocked:kind=permission", 5), "ready | background 0/0 | awaiting-user permission");
  assert.equal(m.osc("state=blocked:kind=permission", 6), "");
  assert.equal(m.started(1), "turn-started | awaiting-user permission");
  assert.equal(m.activity(), "needs-input");
  assert.equal(m.osc("state=working", 7), "awaiting-cleared");
  assert.equal(m.activity(), "working");
});

test("合わせ方: 返事が済んで作業に戻ったのに記録の turn がまだ無い間は、待機中にしない", () => {
  const m = merged();
  m.osc("state=blocked:kind=question", 5);
  assert.equal(m.osc("state=working", 6), "");
  assert.equal(m.activity(), "needs-input");
  assert.equal(m.started(1), "turn-started");
  assert.equal(m.activity(), "working");
});

test("合わせ方: turn が終わっても質問が残っていれば needs-input。画面が閉じたら idle", () => {
  const m = merged();
  m.started(1);
  m.osc("state=blocked:kind=question", 2);
  assert.equal(m.ended(1), `${ENDED} | awaiting-user question`);
  assert.equal(m.activity(), "needs-input");
  assert.equal(m.osc("state=idle", 3), "awaiting-cleared");
  assert.equal(m.activity(), "idle");
});

test("合わせ方: 起動の確認は screen-block。閉じるまで準備完了にしない。知らない確認も id を付けて出す", () => {
  const m = merged();
  assert.equal(m.osc("state=blocked:kind=permission:id=startup/hooks"), "screen-block unknown startup/hooks");
  assert.equal(m.osc("state=blocked:kind=permission:id=startup/hooks"), "");
  assert.equal(m.osc("state=idle:app=codex"), "");
  assert.equal(m.activity(), "unknown");
  assert.equal(m.osc("state=clear:id=startup/hooks"), "screen-block-closed unknown startup/hooks | ready | background 0/0");
  assert.equal(m.osc("state=blocked:kind=auth"), "awaiting-user unknown");
});

test("合わせ方: 食い違いは、続いた時だけ 1 回知らせる。記録の turn で元に戻る", () => {
  const m = merged();
  m.osc("state=working", 0);
  assert.equal(m.check(0), null);
  assert.equal(m.check(MISMATCH_GRACE_MS - 1), null);
  assert.equal(m.check(MISMATCH_GRACE_MS), "no-turn");
  assert.equal(m.check(MISMATCH_GRACE_MS * 2), null);
  assert.equal(m.background(1, 0, 5000), ""); // 数だけ出すと、待機中に見える
  assert.equal(m.started(1), "turn-started | background 1/0");
  m.osc("state=done", 6000);
  assert.equal(m.check(6000, "subagent"), null);
  assert.equal(m.check(20_000, "subagent"), null); // subagent の画面の状態は、会話の物ではない
  assert.equal(m.check(20_000), null);
  assert.equal(m.check(20_000 + MISMATCH_GRACE_MS), "no-end");
  assert.equal(m.ended(1), `${ENDED} | background 1/0`);
});

test("合わせ方: 記録が読めなくても、許可待ちの間は needs-input のまま。済んだ後に分からなくなる", () => {
  for (const after of ["working", "done"]) {
    const m = merged();
    m.osc("state=working", 0);
    assert.equal(m.check(0), null);
    m.osc("state=blocked:kind=permission", 100);
    assert.equal(m.check(60_000), null);
    assert.equal(m.osc(`state=${after}`, 60_100), "");
    assert.equal(m.activity(), "needs-input");
    assert.equal(m.check(60_200), "no-turn");
  }
});

test("合わせ方: 分からない間の許可待ちが済んだら、分からない事をもう一度知らせる", () => {
  const m = merged();
  m.osc("state=working", 0);
  m.check(0);
  assert.equal(m.check(MISMATCH_GRACE_MS), "no-turn");
  assert.equal(m.osc("state=blocked:kind=permission", 5000), "awaiting-user permission");
  assert.equal(m.check(5100), null);
  assert.equal(m.osc("state=done", 6000), "");
  assert.equal(m.check(6100), "no-turn");
  assert.equal(m.check(6200), null);
});

test("合わせ方: 端末の列より先に記録で終わった短い turn を、食い違いと見ない", () => {
  const m = merged();
  m.osc("state=idle");
  m.started(10);
  m.ended(30);
  m.osc("state=working", 40);
  m.osc("state=error", 50);
  assert.equal(m.check(100), null);
  assert.equal(m.check(60_000), null);
});

// --- 記録の読み手 -----------------------------------------------------------------------------------------------------

const DAY0 = Date.parse("2026-01-02T03:04:05.000Z");
const [A, B, KID] = [1, 2, 3].map((n) => `019b7ca9-8d38-700${n}-8000-0000${n}0000000`) as [string, string, string];

/** 記録と題名を手で書く。clock を渡すと、その時計で、poll した時だけ読む。 */
function stage(t: TestContext, clock?: { ms: number }) {
  const dir = mkdtempSync(join(tmpdir(), "codex-stage-"));
  const now = (): number => (clock ? DAY0 + clock.ms : Date.now());
  const s = createCodexSignals({ host: { log: () => {} }, now, intervalMs: clock ? 2 ** 30 : 5 });
  t.after(() => {
    s.source.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const seen: string[] = [];
  const pathOf = (id: string): string => join(dir, "sessions/2026/01/02", `rollout-2026-01-02T03-04-05-${id}.jsonl`);
  const write = (id: string, payload: object): void => {
    const path = pathOf(id);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ timestamp: new Date(now()).toISOString(), type: "history_mode" in payload ? "session_meta" : "event_msg", payload })}\n`);
  };
  return {
    s,
    seen,
    open: (id: string, subagent = false) => write(id, { id, history_mode: "paginated", ...(subagent ? { thread_source: "subagent" } : {}) }),
    started: (id: string, turn: string) => write(id, { type: "task_started", turn_id: turn }),
    ended: (id: string, turn: string) => write(id, { type: "task_complete", turn_id: turn, last_agent_message: turn }),
    write,
    path: pathOf,
    said: (id: string, text: string) => write(id, { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text }] } }),
    agentCall: (id: string, tool: string, to: string) => write(id, { type: "item_completed", item: { type: "CollabAgentToolCall", tool, status: "completed", receiver_thread_ids: [to] } }),
    title: (id: string) => s.screen.feed({ raw: Buffer.from(`\x1b]0;Ready | ${id.slice(0, 29)}...\x07`), text: "" }, now()),
    start: (onEvents = (es: readonly AgentEvent[]) => void seen.push(...es.map(brief))) => s.source.start({ session: "s", cwd: "/", home: { id: "d", env: {}, dir }, launchedAt: now() - 1000, conversationId: A, onEvents }),
    /** 前に見た後に出た event。 */
    next: async () => {
      await s.poll();
      return seen.splice(0).join(" | ");
    },
    until: async (n: number): Promise<void> => {
      await waitUntil(`知らせが ${n} 件届く`, () => seen.length >= n, { stepMs: 5, state: () => seen });
    },
  };
}

test("読み手: 記録が消えている間に読んでも、同じ内容を含んで戻った時に、出した event をもう一度出さない", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.started(A, "a");
  g.ended(A, "a");
  assert.match(await g.next(), /turn-ended/);
  rmSync(g.path(A));
  clock.ms += 100;
  assert.equal(await g.next(), "", "消えている間は何も出さない");
  g.open(A); // 同じ内容を書き直して、続きに新しい turn
  g.started(A, "a");
  g.ended(A, "a");
  g.started(A, "b");
  clock.ms += 100;
  const out = await g.next();
  assert.equal(out.split(" | ").filter((e) => e === "turn-started").length, 1, out);
  assert.doesNotMatch(out, /turn-ended/, out);
});

test("読み手: 同じ内容を含んで戻った file に足された新しい行の event は出す", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.started(A, "a");
  g.ended(A, "a");
  assert.match(await g.next(), /turn-ended/);
  rmSync(g.path(A));
  clock.ms += 100;
  await g.next();
  g.open(A);
  g.started(A, "a");
  g.ended(A, "a");
  g.started(A, "b");
  g.ended(A, "b");
  clock.ms += 100;
  const out = await g.next();
  assert.equal(out.split(" | ").filter((e) => e === "turn-started").length, 1, out);
  assert.match(out, /turn-ended complete "b"/, out);
  assert.doesNotMatch(out, /turn-ended complete "a"/, out);
});

test("読み手: 消えて戻った file の中身が別の会話に替わっていたら、新しい会話の event を普通に出す", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.started(A, "a");
  g.ended(A, "a");
  assert.match(await g.next(), /turn-ended/);
  rmSync(g.path(A));
  clock.ms += 100;
  await g.next();
  g.open(A);
  g.started(A, "x");
  g.ended(A, "x");
  clock.ms += 100;
  const out = await g.next();
  assert.match(out, /turn-started/, out);
  assert.match(out, /turn-ended complete "x"/, out);
});

test("読み手: 会話を移る時、前の会話の最後に書かれた終わりを落とさない", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.started(A, "a");
  assert.equal(await g.next(), `conversation ${A} | ready | background 0/0 | turn-started`);
  clock.ms += 100;
  g.ended(A, "a");
  g.title(B);
  g.open(B);
  g.started(B, "b");
  assert.equal(await g.next(), `turn-ended complete "a" | conversation ${B} | usage null/null null% | turn-started`);
});

test("読み手: 移った後も、前の会話で動いている subagent を数える。戻ったら、続きから読む", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.open(KID, true);
  g.started(A, "a");
  g.agentCall(A, "spawn_agent", KID);
  g.started(KID, "k");
  g.ended(A, "a");
  assert.match(await g.next(), /background 1\/0 \| turn-ended complete "a"$/);
  g.title(B);
  g.open(B);
  assert.equal(await g.next(), `conversation ${B} | usage null/null null%`);
  clock.ms += 60_000;
  g.ended(KID, "k");
  assert.equal(await g.next(), "background 0/0");
  g.title(A);
  g.started(A, "a2");
  assert.equal(await g.next(), `conversation ${A} | usage null/null null% | turn-started`);
});

test("読み手: 移った先で turn が動いていなければ、前の会話の turn を裏の作業に数える", async (t) => {
  const g = stage(t, { ms: 0 });
  g.start();
  g.open(A);
  g.started(A, "a");
  await g.next();
  g.title(B);
  g.open(B);
  assert.equal(await g.next(), `conversation ${B} | usage null/null null% | idle | background 1/0`);
  g.ended(A, "a");
  assert.equal(await g.next(), "background 0/0");
});

test("読み手: 子の turn を先に読んだ後に指示の行が来ても、終わった子を数え続けない", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.open(KID, true);
  g.started(A, "a");
  g.agentCall(A, "spawn_agent", KID);
  g.started(KID, "k1");
  assert.match(await g.next(), /background 1\/0$/);
  g.ended(KID, "k1");
  g.started(KID, "k2");
  assert.equal(await g.next(), "");
  clock.ms += 200;
  g.agentCall(A, "send_input", KID);
  assert.equal(await g.next(), "");
  g.ended(KID, "k2");
  assert.equal(await g.next(), "background 0/0");
});

test("読み手: 始めたはずの子の記録が見つからなければ、数は分からない。見つかれば分かる", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.start();
  g.open(A);
  g.started(A, "a");
  g.agentCall(A, "spawn_agent", KID);
  assert.match(await g.next(), /background 1\/0$/);
  clock.ms += 6000;
  assert.equal(await g.next(), "background null/0");
  g.open(KID, true);
  g.started(KID, "k");
  g.ended(KID, "k");
  clock.ms += 6000;
  assert.equal(await g.next(), "background 0/0");
});

test("読み手: start の後、自分で読み続ける。stop の後は、読まず・出さず、何度呼んでもよい", async (t) => {
  const g = stage(t);
  g.start();
  await sleep(20); // 記録は後から出来る
  g.open(A);
  g.title(A);
  await g.until(1);
  g.started(A, "a");
  await g.until(4);
  g.ended(A, "a");
  await g.until(5);
  assert.deepEqual(g.seen, [`conversation ${A}`, "ready", "background 0/0", "turn-started", 'turn-ended complete "a"']);
  g.s.source.ingest("hook", { broken: true });
  g.s.source.stop();
  g.s.source.stop();
  g.started(A, "b");
  await sleep(60);
  await g.s.poll();
  assert.equal(g.seen.length, 5);
});

test("読み手: 受け手が stop した後は、次のまとまりを出さない", async (t) => {
  const g = stage(t);
  g.open(A);
  g.started(A, "a");
  g.ended(A, "a");
  let batches = 0;
  g.start((es) => {
    batches++;
    g.seen.push(...es.map(brief));
    if (es.some((e) => e.type === "ready")) g.s.source.stop();
  });
  await g.until(2);
  await sleep(40);
  assert.equal(batches, 1);
  assert.deepEqual(g.seen.slice(0, 2), [`conversation ${A}`, "ready"]);
  g.seen.length = 0;
  g.started(A, "b");
  await g.s.poll();
  assert.deepEqual(g.seen, [], "止めた後は出さない");
});

test("材料: 期待した以外の端末の文字・path・codex の文が残っていない", () => {
  const allowed = /^(<removed>|T-[\w-]+( \w+)+|\w+ answer|Implement the plan\.|<proposed_plan>[\s\S]*|# Plan[\s\S]*|Process running with session ID \d+|codex-cli [\d.]+|[\w./:+-]*)$/;
  const walk = (v: unknown, where: string): void => {
    if (typeof v === "string") assert.match(v, allowed, where);
    else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
  };
  for (const n of sceneNames()) {
    const s: CodexScene = loadScene(n);
    walk(s.files, n);
    const text = Buffer.from(s.tty.map(([, x]) => x).join(""), "latin1").toString("utf8");
    const plain = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[P_^X][^\x1b]*\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g, "");
    assert.match(plain, /^[x・\s\x00-\x1f\x7f]*$/, n);
  }
});

test("知らせの確かめ: 入れた後に出た同じ文の行だけを見る（前に同じ文が在っても取り違えない）", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.open(A);
  g.start();
  g.title(A);
  g.started(A, "a");
  g.said(A, "same text");
  g.ended(A, "a");
  await g.s.poll();
  const since = await g.s.messages.begin(A, "same text");
  assert.equal(since, 1);
  assert.equal(await g.s.messages.confirm(A, "same text", since, 0), false, "前の行は数えない");
  const waiting = g.s.messages.confirm(A, "same text", since, 5000);
  clock.ms += 100;
  g.started(A, "b");
  g.said(A, "same text");
  clock.ms += 100;
  await g.s.poll();
  assert.equal(await waiting, true);
  assert.equal(await g.s.messages.confirm(A, "same text", since, 0), true, "recheck は列に入れ直さず、記録だけを見る");
  assert.equal(await g.s.messages.confirm(A, "other", 0, 0), false);
  assert.equal(await g.s.messages.confirm(A, "never", since, 30), false, "時間切れは false");
});

test("計画の選択の印は、center の知らせの turn では消えず、利用者が答えた時に消える", () => {
  const m = createCodexMerge();
  const kinds = (evs: { type: string; kind?: string }[]) => evs.filter((e) => e.type === "awaiting-user").map((e) => e.kind);
  m.screen({ type: "status", id: "x", state: "idle", kind: "idle" } as never, 1);
  m.record({ type: "turn-started", at: 2 });
  assert.deepEqual(kinds(m.record({ type: "turn-ended", at: 3, outcome: "complete", lastMessage: null }, true)), ["plan"]);
  // 知らせの turn（始まりでは出さない。終わりで計画の選択を戻す）
  assert.deepEqual(kinds(m.record({ type: "turn-started", at: 4 })), []);
  assert.deepEqual(kinds(m.record({ type: "turn-ended", at: 5, outcome: "complete", lastMessage: null }, false, true)), ["plan"]);
  // 利用者が答えた turn では消える
  m.record({ type: "turn-started", at: 6 });
  m.answered();
  assert.deepEqual(kinds(m.record({ type: "turn-ended", at: 7, outcome: "complete", lastMessage: null }, false, false)), []);
});

function planShown() {
  const m = createCodexMerge();
  m.screen({ type: "status", id: "x", state: "idle", kind: "idle" } as never, 1);
  m.record({ type: "turn-started", at: 2 });
  m.record({ type: "turn-ended", at: 3, outcome: "complete", lastMessage: null }, true);
  return m;
}
const types = (evs: { type: string }[]) => evs.map((e) => e.type);

test("計画の選択を Esc だけの入力で閉じると、入力待ちの印が消える（矢印などの列の先頭の ESC では消えない）", () => {
  const m = planShown();
  assert.deepEqual(types(m.userInput(Buffer.from("\x1b[B"), 10)), [], "矢印キー");
  assert.deepEqual(types(m.userInput(Buffer.from("\x1b[B\r"), 11)), [], "ESC を含む列");
  assert.deepEqual(types(m.userInput(Buffer.from("\x1b"), 12)), ["awaiting-cleared"]);
  assert.deepEqual(types(m.userInput(Buffer.from("\x1b"), 13)), [], "印が無ければ何も出さない");
  assert.deepEqual(types(m.settle(100_000)), []);
});

test("計画の選択を Enter で閉じて turn が始まらなければ、grace の後に印が消える。turn が始まれば消さない", () => {
  const m = planShown();
  assert.deepEqual(types(m.userInput(Buffer.from("\r"), 10)), []);
  assert.deepEqual(types(m.settle(10 + PLAN_ENTER_GRACE_MS - 1)), [], "grace の間は残す");
  assert.deepEqual(types(m.settle(10 + PLAN_ENTER_GRACE_MS)), ["awaiting-cleared"]);
  const y = planShown();
  y.userInput(Buffer.from("\r"), 10);
  y.record({ type: "turn-started", at: 500 }); // 「Yes, implement」: turn が始まる
  assert.deepEqual(types(y.settle(10 + PLAN_ENTER_GRACE_MS * 2)), []);
});

test("計画の選択を数字 1 文字（1・2・3）で選ぶと、Enter と同じに扱う（grace の後に消える。turn が始まれば消さない。2 文字以上は決定にしない）", () => {
  for (const k of ["1", "2", "3"]) {
    const m = planShown();
    assert.deepEqual(types(m.userInput(Buffer.from(k), 10)), []);
    assert.deepEqual(types(m.settle(10 + PLAN_ENTER_GRACE_MS - 1)), [], "grace の間は残す");
    assert.deepEqual(types(m.settle(10 + PLAN_ENTER_GRACE_MS)), ["awaiting-cleared"]);
  }
  const y = planShown();
  y.userInput(Buffer.from("1"), 10);
  y.record({ type: "turn-started", at: 500 });
  assert.deepEqual(types(y.settle(10 + PLAN_ENTER_GRACE_MS * 2)), []);
  const z = planShown();
  z.userInput(Buffer.from("12"), 10);
  assert.deepEqual(types(z.settle(10 + PLAN_ENTER_GRACE_MS * 2)), []);
});

test("知らせの確かめ: 起動より前（T）の行を、起動が T+1 秒の読み手でも、渡した時刻以後なら届いたと見る", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.open(A);
  g.started(A, "a");
  g.said(A, "late text"); // 時刻 T = DAY0
  g.said(A, "early text");
  clock.ms = 2000;
  g.start(); // launchedAt = T + 1 秒
  g.title(A);
  await g.s.poll();
  assert.equal(await g.s.messages.confirm(A, "late text", 0, 0, DAY0 - 10), true, "渡した時刻以後の行");
  assert.equal(await g.s.messages.confirm(A, "late text", 0, 0, DAY0 + 1), false, "渡した時刻より前の行は届いた印にしない");
  assert.equal(await g.s.messages.confirm(A, "never", 0, 0, DAY0 - 10), false);
});

test("知らせの確かめ: 同じ本文を 2 回送ると 2 件とも届く（時刻で見る時も 1 つの行で 2 件を消さない）", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.open(A);
  g.started(A, "a");
  g.said(A, "dup"); // 1 件目 T
  clock.ms = 500;
  g.said(A, "dup"); // 2 件目 T+0.5
  clock.ms = 2000;
  g.start();
  g.title(A);
  await g.s.poll();
  assert.equal(await g.s.messages.confirm(A, "dup", 0, 0, DAY0), true, "1 件目");
  assert.equal(await g.s.messages.confirm(A, "dup", 0, 0, DAY0 + 400), true, "2 件目");
  assert.equal(await g.s.messages.confirm(A, "dup", 0, 0, DAY0 + 600), false, "2 件目の後に渡した物は、まだ無い");
});

test("知らせの確かめ: 同じ本文の 2 件を渡し、行が 1 つしか無い時は、1 件だけを届いた事にする（起き直しをまたぐ時）", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.open(A);
  g.started(A, "a");
  g.said(A, "same"); // 1 件目の行だけ（2 件目は入っていない）
  clock.ms = 2000;
  g.start();
  g.title(A);
  await g.s.poll();
  assert.equal(await g.s.messages.confirm(A, "same", 0, 0, DAY0 - 20), true, "1 件目");
  assert.equal(await g.s.messages.confirm(A, "same", 0, 0, DAY0 - 10), false, "2 件目は同じ行で届いた事にしない");
  await g.s.poll();
  assert.equal(await g.s.messages.confirm(A, "same", 0, 0, DAY0 - 10), false, "読み直しても行を 2 回持たない");
});

test("知らせの確かめ: 起き直しをまたぐ時、知らせの行が記録の末尾 4 MiB より前に在っても見つけ、file は 1 回だけ探す", async (t) => {
  const clock = { ms: 0 };
  const g = stage(t, clock);
  g.open(A);
  g.started(A, "a");
  g.said(A, "far text"); // 時刻 T（末尾の読み始めより前に押し出す）
  const big = "x".repeat(4000);
  for (let i = 0; i < 1200; i++) g.write(A, { type: "agent_message", message: big }); // 約 4.8 MiB
  clock.ms = 2000;
  g.start();
  g.title(A);
  await g.s.poll();
  assert.equal(await g.s.messages.confirm(A, "far text", 0, 0, DAY0 - 10), true, "末尾より前の行で届いたと見る");
  assert.equal(await g.s.messages.confirm(A, "far text", 0, 0, DAY0 - 5), false, "同じ行で 2 件目を届いた事にしない");
  assert.equal(await g.s.messages.confirm(A, "far text", 0, 0, DAY0 - 5), false, "探し直しても行を 2 回持たない");
  assert.equal(await g.s.messages.confirm(A, "never", 0, 0, DAY0 - 10), false, "無い物は無い");
});
