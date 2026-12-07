import assert from "node:assert/strict";
import { test } from "node:test";
import { reduceActivity, viewOf, type ActivityState } from "../src/agents/activity.js";
import { eventsFromHook } from "../src/agents/claude/hook-events.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// 旧 tracker（session-activity.ts）を消す前に、同じ hook の列を流して記録した結果（golden: fixtures/agents-activity-golden.json。既存の列は全 step、乱数の列は sha256）と、
// 「hook → 正規化 event → reducer」の結果が毎回一致する事を確かめる。golden は旧 tracker の出力（idle_prompt を待機にする・ready で裏の作業を 0 に戻す動きも含む）。

interface Step {
  name: string;
  payload: unknown;
  startedAt: string | null;
  /** この step の時刻（ms）。両側が同じ時計を読む。 */
  clock: number;
}
type Seq = Step[];

interface Observed {
  changed: boolean;
  message: string | null;
  views: unknown[];
}

const VIEWS: [string, string | null, boolean][] = [
  ["a", "S1", true],
  ["a", "S2", true],
  ["a", "S1", false],
  ["b", "S1", true],
  ["b", "S2", true],
];

const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/agents-activity-golden.json", import.meta.url), "utf8")) as Record<string, unknown>;

/** 変換 + reducer（tracker の外側の「session ごと・起動ごとに state を持つ」所だけを、ここで写している。本番の配線は task 1.2） */
function runNew(seq: Seq): Observed[] {
  let clock = 0;
  const held = new Map<string, { startedAt: string; state: ActivityState }>();
  return seq.map((s) => {
    clock = s.clock;
    const events = eventsFromHook(s.payload, () => clock);
    let changed = false;
    let message: string | null = null;
    if (!s.startedAt) message = reduceActivity(null, events, clock).message;
    else if (events.length > 0) {
      const prev = held.get(s.name);
      const r = reduceActivity(prev?.startedAt === s.startedAt ? prev.state : null, events, clock);
      message = r.message;
      if (r.state) held.set(s.name, { startedAt: s.startedAt, state: r.state });
      changed = r.changed;
    }
    const views = VIEWS.map(([n, st, run]) => {
      const h = held.get(n);
      return !run || !h || h.startedAt !== st ? viewOf(null) : viewOf(h.state);
    });
    return { changed, message, views };
  });
}

function assertSame(seq: Seq, label: string): void {
  const b = runNew(seq);
  const g = GOLDEN[label];
  if (typeof g === "string") {
    assert.equal(createHash("sha256").update(JSON.stringify(b)).digest("hex"), g, `${label}`);
    return;
  }
  const a = g as Observed[];
  assert.equal(b.length, a.length, label);
  for (let i = 0; i < seq.length; i++) {
    assert.deepEqual(b[i], a[i], `${label} step ${i}: ${JSON.stringify(seq[i])}`);
  }
}

// --- 今の session-activity.test.ts にある hook の列（そのまま） ---------------------------------------------------------

const ev = (hook_event_name: string, rest: Record<string, unknown> = {}) => ({ hook_event_name, ...rest });
const subTask = (id: string) => ({ id, type: "subagent", status: "running", agent_type: "general-purpose" });
const seqOf = (items: [unknown, string?][], name = "a"): Seq =>
  items.map(([payload, startedAt], i) => ({ name, payload, startedAt: startedAt === undefined ? "S1" : startedAt === "null" ? null : startedAt, clock: 1_000_000 + i * 1000 }));

const EXISTING: Record<string, Seq> = {
  "tracker: 状態が変わった時だけ true": seqOf([[ev("UserPromptSubmit")], [ev("PostToolUse")], [ev("Stop")], [ev("Stop"), "null"], [ev("Foo")]]),
  "tracker: 発火時刻が古い event は捨てる": seqOf([
    [{ ...ev("Stop"), bantou_ts: 2000 }],
    [{ ...ev("PostToolUse"), bantou_ts: 1000 }],
    [{ ...ev("UserPromptSubmit"), bantou_ts: 3000 }],
    [{ ...ev("SessionStart", { source: "startup" }), bantou_ts: 10 }, "S2"],
  ]),
  "lastMessage / publish": seqOf([
    [ev("Stop", { last_assistant_message: "終わった" })],
    [ev("StopFailure", { last_assistant_message: "API Error" })],
    [ev("UserPromptSubmit", { last_assistant_message: "x" })],
    [ev("Stop")],
    [ev("Stop", { last_assistant_message: "  \n" })],
    [null],
    ["x"],
    [[]],
    [1],
    [ev("Stop", { last_assistant_message: "一つ目" })],
    [ev("PostToolUse")],
    [ev("Stop", { last_assistant_message: "二つ目" })],
  ]),
  "(A) subagent の Start / Stop": seqOf([
    [ev("UserPromptSubmit")],
    [ev("SubagentStart", { agent_id: "ag1", agent_type: "Explore" })],
    [ev("Stop", { background_tasks: [{ id: "ag1", type: "subagent", status: "running", agent_type: "Explore" }] })],
    [ev("Notification", { notification_type: "idle_prompt" })],
    [ev("SubagentStop", { agent_id: "ag1", agent_type: "Explore", background_tasks: [] })],
  ]),
  "(A) background の subagent が tool を使っても本体は待機": seqOf([
    [ev("Stop", { background_tasks: [{ id: "ag1", type: "subagent", status: "running" }] })],
    [ev("PreToolUse", { tool_name: "Bash", agent_id: "ag1" })],
    [ev("PostToolUse", { tool_name: "Bash", agent_id: "ag1" })],
  ]),
  "(A) background の shell / monitor": seqOf([
    [ev("UserPromptSubmit")],
    [ev("Stop", { background_tasks: [{ id: "t1", type: "shell", status: "running", command: "sleep 600" }, { id: "t2", type: "monitor", status: "running" }], session_crons: [] })],
    [ev("UserPromptSubmit")],
    [ev("Stop", { background_tasks: [] })],
  ]),
  "(A) background_tasks の無い Stop・SessionStart・起動し直し": seqOf([
    [ev("SubagentStart", { agent_id: "ag1" })],
    [ev("Stop")],
    [ev("SessionStart", { source: "resume" })],
    [ev("SubagentStart", { agent_id: "ag2" })],
    [ev("Stop"), "S2"],
  ]),
  "(A) Stop の snapshot が正": seqOf([[ev("SubagentStart", { agent_id: "lost" })], [ev("Stop", { background_tasks: [] })]]),
  "(A) 並行する subagent": seqOf([
    [ev("SubagentStart", { agent_id: "x" })],
    [ev("SubagentStart", { agent_id: "y" })],
    [ev("SubagentStop", { agent_id: "x" })],
    [ev("SubagentStop", { agent_id: "y" })],
  ]),
  "(B) cap の 3 状態（background 無し）": seqOf([
    [ev("Stop")],
    [ev("UserPromptSubmit")],
    [ev("PermissionRequest", { tool_name: "Bash" })],
    [ev("PostToolUse", { tool_name: "Bash" })],
    [ev("PreToolUse", { tool_name: "AskUserQuestion" })],
    [ev("Stop")],
  ]),
  "(B) cap の 3 状態（background 有り）": seqOf([
    [ev("Stop", { background_tasks: [{ id: "t1", type: "shell", status: "running" }] })],
    [ev("UserPromptSubmit")],
    [ev("PermissionRequest", { tool_name: "Bash" })],
    [ev("PostToolUse", { tool_name: "Bash" })],
    [ev("PreToolUse", { tool_name: "AskUserQuestion" })],
    [ev("Stop", { background_tasks: [{ id: "t1", type: "shell", status: "running" }] })],
  ]),
  "(B) subagent の許可待ち": seqOf([
    [ev("UserPromptSubmit")],
    [ev("PermissionRequest", { tool_name: "Bash", agent_id: "ag1" })],
    [ev("PostToolUse", { tool_name: "Bash", agent_id: "ag1" })],
  ]),
  "tracker: compact・壊れた入力・未対応 event": seqOf([
    [ev("UserPromptSubmit")],
    [ev("SessionStart", { source: "compact" })],
    [null],
    ["x"],
    [[]],
    [1],
    [ev("SessionEnd")],
    [ev("Foo")],
  ]),
  "(a) snapshot に別の Start / Stop が重なる": seqOf([
    [ev("Stop", { background_tasks: [subTask("X")] })],
    [ev("SubagentStart", { agent_id: "a", agent_type: "Explore" })],
    [ev("SubagentStop", { agent_id: "a", agent_type: "Explore", background_tasks: [subTask("X")] })],
    [ev("SubagentStart", { agent_id: "b" })],
    [ev("SubagentStop", { agent_id: "b", background_tasks: [subTask("X"), subTask("b")] })],
    [ev("SubagentStop", { agent_id: "ghost" })],
  ]),
  "(b) Start だけで Stop が来ない": seqOf([
    [ev("SubagentStart", { agent_id: "teammate", agent_type: "teammate" })],
    [ev("Stop", { background_tasks: [] })],
    [ev("SubagentStart", { agent_id: "resumed" })],
    [ev("SubagentStart", { agent_id: "other" })],
    [ev("SubagentStop", { agent_id: "other", background_tasks: [] })],
  ]),
  "(c) Start の無い SubagentStop": seqOf([
    [ev("Stop", { background_tasks: [subTask("X"), subTask("Y")] })],
    [ev("SubagentStop", { agent_id: "internal", agent_type: "", background_tasks: [subTask("X"), subTask("Y")] })],
    [ev("SubagentStop", { agent_id: "internal2", agent_type: "" })],
  ]),
  "(c) background の shell は SubagentStop の snapshot で置き換わる": seqOf([
    [ev("Stop", { background_tasks: [subTask("X"), { id: "sh", type: "shell", status: "running" }] })],
    [ev("SubagentStop", { agent_id: "internal", background_tasks: [subTask("X")] })],
  ]),
  "旧 event の組（Start / Stop 無し）の既存 session": seqOf([
    [ev("UserPromptSubmit")],
    [ev("PostToolUse", { tool_name: "Agent" })],
    [ev("Stop", { background_tasks: [subTask("X"), { id: "sh", type: "shell", status: "running" }] })],
    [ev("UserPromptSubmit")],
    [ev("Stop", { background_tasks: [] })],
  ]),
};

for (const [label, seq] of Object.entries(EXISTING)) {
  test(`並べて比べる（既存の列）: ${label}`, () => assertSame(seq, label));
}

// --- 乱数の列（種を固定） -----------------------------------------------------------------------------------------------

const SEEDS = 2000;
const STEPS = 40;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AGENT_IDS: unknown[] = ["a1", "a2", "b", "", 5, undefined, undefined, undefined];
const TOOLS = ["Bash", "AskUserQuestion", "ExitPlanMode", "Agent", undefined, 3];
const NOTIFICATIONS: unknown[] = ["idle_prompt", "permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input", "auth_success", undefined, 7];
const SOURCES: unknown[] = ["startup", "resume", "clear", "compact", undefined];
const MESSAGES: unknown[] = ["応答", "x", "", "  \n", undefined, 1, " 前後 "];
const NAMES = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied", "Notification", "Stop", "StopFailure", "SubagentStart", "SubagentStop", "SessionEnd", "Foo"];

function generate(seed: number): Seq {
  const r = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const tasksList = (): unknown => {
    const k = r();
    if (k < 0.3) return undefined;
    if (k < 0.35) return "oops";
    const n = Math.floor(r() * 4);
    return Array.from({ length: n }, () => {
      const x = r();
      if (x < 0.08) return null;
      if (x < 0.12) return 5;
      return { id: pick(["a1", "a2", "b", "t1", "t2", "", 9]), type: pick(["subagent", "subagent", "shell", "monitor", "workflow", undefined]), status: "running" };
    });
  };
  const one = (): unknown => {
    if (r() < 0.04) return pick([null, "x", [], 1, {}]);
    const name = pick(NAMES);
    const p: Record<string, unknown> = { hook_event_name: name };
    if (r() < 0.04) p.hook_event_name = pick([1, "", undefined]);
    const agent = pick(AGENT_IDS);
    if (agent !== undefined) p.agent_id = agent;
    const tool = pick(TOOLS);
    if (tool !== undefined) p.tool_name = tool;
    const n = pick(NOTIFICATIONS);
    if (n !== undefined) p.notification_type = n;
    const src = pick(SOURCES);
    if (src !== undefined) p.source = src;
    const m = pick(MESSAGES);
    if (m !== undefined) p.last_assistant_message = m;
    const bt = tasksList();
    if (bt !== undefined) p.background_tasks = bt;
    return p;
  };
  const seq: Seq = [];
  let clock = 1_000_000;
  let counter = 5000;
  let last: unknown = one();
  for (let i = 0; i < STEPS; i++) {
    clock += Math.floor(r() * 3) * 1000;
    counter += Math.floor(r() * 3) * 100;
    // 重なり: 直前と同じ payload をそのまま（ts も同じ）もう一度
    const payload: unknown = r() < 0.12 ? structuredClone(last) : one();
    if (typeof payload === "object" && payload !== null && !Array.isArray(payload) && !("bantou_ts" in payload)) {
      const k = r();
      const rec = payload as Record<string, unknown>;
      if (k < 0.55) rec.bantou_ts = counter; // 順序どおり
      else if (k < 0.8) rec.bantou_ts = counter - Math.floor(r() * 600); // 入れ替わり（古い）
      else if (k < 0.85) rec.bantou_ts = pick(["12", Number.NaN, Number.POSITIVE_INFINITY]);
      // 残りは ts 無し（到着時刻を使う）
    }
    last = payload;
    const sa = r();
    const startedAt = sa < 0.8 ? "S1" : sa < 0.9 ? "S2" : sa < 0.95 ? "S1" : null;
    seq.push({ name: r() < 0.85 ? "a" : "b", payload, startedAt, clock });
  }
  // 欠け: 一部の step を落とす
  return seq.filter(() => r() > 0.08);
}

test(`並べて比べる（乱数の列 ${SEEDS} 本、種 1..${SEEDS}、各 ${STEPS} 手以下）`, () => {
  let steps = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const seq = generate(seed);
    steps += seq.length;
    assertSame(seq, `seed ${seed}`);
  }
  assert.ok(steps > SEEDS * STEPS * 0.8);
});

test("乱数の列は、全ての event と、状態の 3 種・background の増減・古い event・compact を実際に通る（空振りでない）", () => {
  const seen = { activity: new Set<string>(), changedTrue: 0, changedFalse: 0, bg: 0, messages: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const seq = generate(seed);
    const o = runNew(seq);
    for (const x of o) {
      (x.changed ? (seen.changedTrue++, 0) : (seen.changedFalse++, 0));
      for (const v of x.views as { activity: string; background: { subagents: number; tasks: number } }[]) {
        seen.activity.add(v.activity);
        if (v.background.subagents > 0 || v.background.tasks > 0) seen.bg++;
      }
      if (x.message) seen.messages++;
    }
  }
  assert.deepEqual([...seen.activity].sort(), ["idle", "needs-input", "unknown", "working"]);
  assert.ok(seen.changedTrue > 1000 && seen.changedFalse > 1000 && seen.bg > 1000 && seen.messages > 500, JSON.stringify(seen));
});

// --- 変換の個別の確認 ---------------------------------------------------------------------------------------------------

test("eventsFromHook: awaiting の種類・StopFailure の種類・状態に関わらない物は空", () => {
  const now = () => 7;
  assert.deepEqual(eventsFromHook(ev("PermissionRequest"), now), [{ type: "awaiting-user", at: 7, kind: "permission" }]);
  assert.deepEqual(eventsFromHook(ev("PreToolUse", { tool_name: "AskUserQuestion" }), now), [{ type: "awaiting-user", at: 7, kind: "question" }]);
  assert.deepEqual(eventsFromHook(ev("PreToolUse", { tool_name: "ExitPlanMode" }), now), [{ type: "awaiting-user", at: 7, kind: "plan" }]);
  assert.deepEqual(eventsFromHook(ev("Notification", { notification_type: "agent_needs_input" }), now), [{ type: "awaiting-user", at: 7, kind: "unknown" }]);
  assert.deepEqual(eventsFromHook(ev("StopFailure", { error: "rate_limit" }), now), [{ type: "turn-ended", at: 7, outcome: "error", lastMessage: null, errorKind: "rate_limit" }]);
  assert.deepEqual(eventsFromHook({ ...ev("Stop", { last_assistant_message: "x" }), bantou_ts: 3 }, now), [{ type: "turn-ended", at: 3, outcome: "complete", lastMessage: "x" }]);
  for (const v of [null, "x", [], ev("SessionEnd"), ev("SessionStart", { source: "compact" }), ev("Notification", { notification_type: "auth_success" })]) assert.deepEqual(eventsFromHook(v, now), []);
});

test("reduceActivity: 分からない時は unknown（usage だけでは idle にならない）。background の null は null のまま", () => {
  const u = reduceActivity(null, [{ type: "usage", at: 1, usedTokens: 1, windowTokens: null, percent: null }], 0);
  assert.equal(u.state, null);
  assert.equal(viewOf(u.state).activity, "unknown");
  const r = reduceActivity(null, [{ type: "turn-started", at: 1 }, { type: "background", at: 1, subagents: null, tasks: null }], 0);
  assert.deepEqual(viewOf(r.state).background, { subagents: null, tasks: null });
  assert.equal(viewOf(r.state).activity, "working");
});
