/**
 * 本物の claude 2.1.347 の stream-json の行（fixtures/conversation/real-*.jsonl。id・本文・設定は作り物に替えた物）を
 * 偽の driver で supervisor・hub・agent-events・作業状態に流し、状態・数・結果の種類を確かめる。本物の claude は起こさない。
 * fixture の 1 行 = {dir:"out"|"in", line}。out = claude の stdout、in = center が書いた行（発言・許可の答え・interrupt 等）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { claudeTranscriptOutputs } from "../src/conversation/history-import.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { closeOpenTurn } from "../src/conversation/interrupted-turn.js";
import { createNormalizer } from "../src/conversation/normalize.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { classifyStreamLine, type ConversationEvent, type ConversationEventOf } from "../src/conversation/types.js";
import type { ClaudeStreamDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-driver";
import type { AgentEvent } from "../src/agents/types.js";
import { createSessionActivityTracker } from "../src/session-activity.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-real-stream-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

type Line = Record<string, any>;
type Row = { dir: "in" | "out"; line: Line };
const FIXTURES = join(import.meta.dirname, "..", "..", "agent-bridge", "test", "plugins", "claude", "fixtures", "conversation");
const fixture = (name: string): Row[] => readFileSync(join(FIXTURES, `real-${name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const tick = () => new Promise<void>((r) => setImmediate(r));
/** plugin の event は非同期の口を通って管理へ届く。流した行が届き切るまで macrotask を数回回す */
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

async function setup() {
  const name = `s-${Math.random().toString(36).slice(2, 8)}`;
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
  const askBroker = createAskBroker({ session: name, hub });
  const tracker = createSessionActivityTracker();
  const startedAt = new Date().toISOString();
  const events: ConversationEvent[] = [];
  const published: AgentEvent[] = [];
  const states: SupervisorState[] = [];
  const controls: string[] = [];
  const bridge = createConversationAgentEvents({
    publish: (evs) => {
      published.push(...evs);
      tracker.applyEvents(name, evs, startedAt);
    },
  });
  hub.subscribe(name, hub.page(name, { latest: true }, 1).headSeq, hub.epoch, (item) => {
    if (item.kind === "partial") return;
    events.push(item);
    bridge.onEvent(item);
  });
  let feed: (v: unknown) => void = () => {};
  let exit: () => void = () => {};
  const sup = createClaudeTestConversation({
    session: name, guard, hub, budget, askBroker, claudePath: process.execPath, cwd: ROOT, env: {}, contextPoll: false,
    onStateChange: (st, prev, cause) => {
      states.push(st);
      bridge.onStateChange(st, prev, cause);
    },
    onRestart: (i) => bridge.onRestart(i),
    driverFactory: (o: ClaudeStreamDriverOptions) => {
      feed = (v) => o.onLine(classifyStreamLine(v));
      exit = () => o.onExit?.({ code: 1, signal: null });
      return {
        pid: process.pid,
        exited: null,
        send: (v: unknown) => {
          const r = v as Line;
          if (r.type === "control_request") {
            controls.push(r.request.subtype);
            setImmediate(() => feed({ type: "control_response", response: { subtype: "success", request_id: r.request_id, response: {} } }));
          }
          return true;
        },
        // 本物の driver は stop の後に onExit を呼ぶ。plugin はそこで動いていた subagent・子の道具を閉じる
        stop: async () => { o.onExit?.({ code: 0, signal: null }); return { code: 0, signal: null }; },
      };
    },
  });
  assert.deepEqual(await sup.start(), { ok: true });
  const view = () => {
    const v = tracker.get(name, startedAt, true);
    return { state: sup.state, activity: v.activity, ...v.background };
  };
  /** fixture の 1 行を流す（in は center の口を呼ぶ） */
  const step = async ({ dir, line }: Row) => {
    if (dir === "out") feed(line);
    else if (line.type === "user") sup.send(line.message.content);
    else if (line.type === "control_response") askBroker.answer(line.response.request_id, { decision: line.response.response.behavior }, { kind: "test" });
    else if (line.request.subtype === "interrupt") assert.equal((await sup.interrupt()).ok, true);
    else if (line.request.subtype === "set_permission_mode") assert.equal((await sup.setPermissionMode("acceptEdits")).ok, true);
    await settle();
  };
  return { name, sup, hub, events, published, states, controls, view, step, feed: async (v: unknown) => { feed(v); await settle(); }, exit: () => exit() };
}

type Seen = { row: Row } & ReturnType<Awaited<ReturnType<typeof setup>>["view"]>;
/** fixture を流し、行ごとの直後の状態を返す。until = この行の手前で止める */
async function play(name: string, until?: (r: Row, i: number, rows: Row[]) => boolean) {
  const t = await setup();
  const seen: Seen[] = [];
  const rows = fixture(name);
  for (const [i, row] of rows.entries()) {
    if (until?.(row, i, rows)) break;
    await t.step(row);
    seen.push({ row, ...t.view() });
  }
  const at = (f: (l: Line) => boolean): Seen => {
    const s = seen.find((x) => x.row.dir === "out" && f(x.row.line));
    assert.ok(s, "fixture に目当ての行が無い");
    return s;
  };
  const of = <K extends ConversationEvent["kind"]>(kind: K) => t.events.filter((e): e is ConversationEventOf<K> => e.kind === kind);
  /** 結果の無い tool_call */
  const open = () => {
    const done = new Set(of("tool_result").map((e) => e.toolUseId));
    return of("tool_call").filter((e) => !done.has(e.toolUseId)).map((e) => e.toolUseId);
  };
  return { ...t, seen, at, of, open };
}
const sub = (subtype: string, extra: Line = {}) => (l: Line) => l.type === "system" && l.subtype === subtype && Object.entries(extra).every(([k, v]) => l[k] === v);
const counts = (seen: Seen[]) => seen.map((s) => `${s.subagents}/${s.tasks}`).filter((v, i, a) => v !== a[i - 1]);

// ---- 1: subagent の行で busy に戻らない ----

test("#1 background の subagent の行が result の後に来ても ready・idle のまま（subagent 1）", async () => {
  const t = await play("subagent-background");
  const child = t.seen.filter((s) => s.row.dir === "out" && s.row.line.parent_tool_use_id);
  assert.equal(child.length, 3);
  for (const s of child) assert.deepEqual({ state: s.state, activity: s.activity, subagents: s.subagents }, { state: "ready", activity: "idle", subagents: 1 });
  assert.deepEqual(t.states, ["ready", "busy", "ready", "busy", "ready"]);
  assert.equal(t.published.filter((e) => e.type === "turn-started").length, t.published.filter((e) => e.type === "turn-ended").length);
});

test("#1 待機中に subagent だけを interrupt しても busy で残らない（result は来ない）", async () => {
  // 裏の Bash が終わる（自分で始める turn）手前まで
  const t = await play("interrupt-idle", (r) => r.dir === "out" && sub("task_updated", { task_id: "task-1" })(r.line));
  assert.deepEqual(t.view(), { state: "ready", activity: "idle", subagents: 0, tasks: 1 });
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
});

test("ready の時の interrupt は claude に送られ、状態は変わらない", async () => {
  const t = await play("subagent-background", (r) => r.dir === "out" && sub("task_updated", { task_id: "task-1" })(r.line));
  assert.equal(t.sup.state, "ready");
  const before = t.states.length;
  assert.deepEqual((await t.sup.interrupt()).ok, true);
  assert.equal(t.controls.at(-1), "interrupt");
  assert.equal(t.sup.state, "ready");
  assert.equal(t.states.length, before);
});

// ---- 2: 中断の turn_end ----

for (const [name, what] of [["interrupt-bash", "道具の実行中"], ["interrupt-subagent", "前景の subagent の最中"], ["interrupt-ask", "許可待ち"]] as const) {
  test(`#2 ${what}の interrupt の turn_end は interrupted`, async () => {
    const t = await play(name);
    assert.deepEqual(t.of("turn_end").map((e) => [e.result, e.reason]), [["interrupted", "aborted_tools"]]);
    assert.equal(t.published.find((e) => e.type === "turn-ended")?.type === "turn-ended" && (t.published.find((e) => e.type === "turn-ended") as { outcome?: string }).outcome, "aborted");
    assert.equal(t.sup.state, "ready");
  });
}

test("#2 API の失敗の turn_end は error のまま", async () => {
  const t = await play("api-retry");
  assert.deepEqual(t.of("turn_end").map((e) => [e.result, e.reason]), [["error", "api_error"]]);
});

// ---- 3: subagent と background の数 ----

test("#3 前景の Bash（is_backgrounded false）は数えない。subagent の中の物も", async () => {
  assert.deepEqual(counts((await play("interrupt-bash")).seen), ["0/0"]);
  assert.deepEqual(counts((await play("interrupt-subagent")).seen), ["0/0", "1/0", "0/0"]);
  assert.deepEqual(counts((await play("subagent-background")).seen), ["0/0", "1/0", "0/0"]);
});

test("#3 background の Bash と subagent は数え、終わりで減る", async () => {
  assert.deepEqual(counts((await play("background-bash")).seen), ["0/0", "0/1", "0/0"]);
  assert.deepEqual(counts((await play("interrupt-idle")).seen), ["0/0", "0/1", "1/1", "0/1", "0/0"]);
});

test("#3 前景の Bash が時間切れで background に移ったら、その時から数える", async () => {
  const t = await play("resume-moved-to-background");
  assert.deepEqual(counts(t.seen), ["0/0", "0/1", "0/0"]);
  assert.equal(t.at(sub("task_started")).tasks, 0);
  assert.equal(t.at(sub("task_updated")).tasks, 1);
});

test("#3 subagent の見分けは道具の名前でなく task_type。項目の無い古い claude は名前で見る", () => {
  const out: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (e) => out.push(...e) });
  const ev = (e: Record<string, unknown>) => b.onEvent({ seq: 1, at: 1, sessionId: "s", ...e } as ConversationEvent);
  const last = () => out.filter((e) => e.type === "background").at(-1) as { subagents: number; tasks: number };
  // 入れ子の subagent（親の tool_call は子の行なので名前を覚えていない）
  ev({ kind: "task", taskId: "n", phase: "started", toolUseId: "tn", taskType: "local_agent", backgrounded: false });
  assert.deepEqual([last().subagents, last().tasks], [1, 0]);
  ev({ kind: "tool_call", toolUseId: "ta", name: "Agent", input: {} });
  ev({ kind: "task", taskId: "a", phase: "started", toolUseId: "ta" });
  ev({ kind: "tool_call", toolUseId: "tb", name: "Bash", input: {} });
  ev({ kind: "task", taskId: "b", phase: "started", toolUseId: "tb" });
  assert.deepEqual([last().subagents, last().tasks], [2, 1]);
});

// ---- 4: 結果の来ない子の道具 ----

test("#4 前景の subagent を interrupt したら、結果の来ない子の道具を中断で閉じる（親の結果の前）", async () => {
  const t = await play("interrupt-subagent");
  assert.deepEqual(t.open(), []);
  const r = t.of("tool_result");
  assert.deepEqual(r.map((e) => [e.toolUseId, e.parentToolUseId, e.isError, e.outcome]), [["toolu_2", "toolu_1", true, "interrupted"], ["toolu_1", undefined, true, "interrupted"]]);
});

test("#4 普通に終わった subagent・background の subagent の子は、閉じる event を足さない", async () => {
  for (const name of ["subagent-foreground", "subagent-background", "interrupt-idle"]) {
    const t = await play(name);
    assert.deepEqual(t.open(), [], name);
    const ids = t.of("tool_result").map((e) => e.toolUseId);
    assert.equal(new Set(ids).size, ids.length, `${name}: 結果が二重`);
  }
  // 本体の turn が終わった後も、background の subagent の子は動作中のまま
  const t = await play("subagent-background", (r) => r.dir === "out" && sub("task_notification", { task_id: "task-2" })(r.line));
  assert.deepEqual(t.open(), ["toolu_2"]);
});

test("#4 親の結果が来ないまま turn が終わっても、子は turn_end の前に閉じる", async () => {
  const rows = fixture("interrupt-subagent").filter((r) => !(r.dir === "out" && r.line.type === "user" && !r.line.parent_tool_use_id));
  const t = await setup();
  for (const r of rows) await t.step(r);
  const i = t.events.findIndex((e) => e.kind === "tool_result" && e.toolUseId === "toolu_2" && e.outcome === "interrupted");
  assert.ok(i >= 0 && i < t.events.findIndex((e) => e.kind === "turn_end"));
});

// ---- 5: 道具の結果の種類 ----

test("#5 outcome: 拒否 = denied、中断 = interrupted、本当の失敗と成功には付かない（isError は変えない）", async () => {
  const of = async (name: string) => (await play(name)).of("tool_result").map((e) => [e.toolUseId, e.isError, e.outcome]);
  assert.deepEqual(await of("denied"), [["toolu_1", true, "denied"], ["toolu_2", true, "denied"]]);
  assert.deepEqual(await of("interrupt-bash"), [["toolu_1", true, "interrupted"]]);
  assert.deepEqual(await of("interrupt-ask"), [["toolu_1", true, "interrupted"]]);
  // toolu_1 = 本当の失敗（Exit code 1）、toolu_5 = background の subagent の中の中断（tool_result_meta が無い）
  assert.deepEqual(await of("interrupt-idle"), [["toolu_1", true, undefined], ["toolu_2", false, undefined], ["toolu_3", false, undefined], ["toolu_4", false, undefined], ["toolu_5", true, "interrupted"]]);
});

test("#5 再起動で閉じた tool_result にも interrupted が付く", async () => {
  const t = await play("interrupt-bash", (r) => r.dir === "in" && r.line.request?.subtype === "interrupt");
  assert.equal(closeOpenTurn(t.hub, t.name, { sessionId: "x" }), true);
  assert.deepEqual(t.of("tool_result").map((e) => [e.toolUseId, e.isError, e.outcome]), [["toolu_1", true, "interrupted"]]);
});

test("#5 transcript から取り込んだ会話（center の起き直し）でも outcome が付く", () => {
  // 実測した transcript の行の形（stream の tool_result_meta に当たる物が toolDenialKind・permissionDecision で入る）
  const row = (id: string, extra: Line) => JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error: true }] }, ...extra });
  const text = [
    row("t1", { toolUseResult: "Error: x", toolDenialKind: "permission-rule", permissionDecision: { decision: "reject", source: "user_reject" } }),
    row("t2", { toolUseResult: "User rejected tool use", toolDenialKind: "user-rejected", toolCallEnded: "stopped_during_run" }),
    row("t3", { toolUseResult: "Error: Exit code 1", permissionDecision: { decision: "accept", source: "user_temporary" } }),
  ].join("\n");
  const got = claudeTranscriptOutputs(text, "s").flatMap((o) => (o.type === "event" && o.event.kind === "tool_result" ? [[o.event.toolUseId, o.event.isError, o.event.outcome]] : []));
  assert.deepEqual(got, [["t1", true, "denied"], ["t2", true, "interrupted"], ["t3", true, undefined]]);
});

// ---- 6: 会話に出さない行 ----

test("#6 background_tasks_changed・task_progress は notice にしない", async () => {
  for (const name of ["background-bash", "subagent-foreground", "subagent-background", "interrupt-subagent", "interrupt-idle", "resume-moved-to-background"]) {
    assert.deepEqual((await play(name)).of("notice"), [], name);
  }
});

test("#6 api_retry は再試行中と分かる notice", async () => {
  const n = (await play("api-retry")).of("notice")[0]!;
  assert.deepEqual([n.level, n.code, n.text], ["warn", "api_retry", "API の呼び出しに失敗したので再試行中（1/1 回目）"]);
});

// ---- 7: 自分で始めた turn の始まり ----

test("#7 自分で始めた turn は、最初の出力（message_start）を待たず init の後の requesting で busy・working", async () => {
  for (const name of ["background-bash", "subagent-background", "interrupt-idle", "resume-moved-to-background"]) {
    const t = await play(name);
    const i = t.seen.findLastIndex((s) => s.row.dir === "out" && sub("init")(s.row.line));
    assert.equal(t.seen[i]!.state, "ready", `${name}: init だけでは busy にしない`);
    assert.ok(sub("status", { status: "requesting" })(t.seen[i + 1]!.row.line));
    assert.deepEqual([t.seen[i + 1]!.state, t.seen[i + 1]!.activity], ["busy", "working"], name);
    assert.deepEqual([t.sup.state, t.view().activity], ["ready", "idle"], name);
  }
});

test("#7 turn の始まりでない init で busy にならない: model・permission mode の切り替え、/compact・/model・/clear、--resume の直後の interrupt", async () => {
  const t = await play("failed-background-and-commands");
  // 発言 1 つと自分で始めた turn、command 3 つ。どれも result で終わり、余計な busy は無い
  assert.deepEqual(t.states, ["ready", "busy", "ready", "busy", "ready", "busy", "ready", "busy", "ready", "busy", "ready"]);
  assert.deepEqual([t.sup.state, t.view().activity], ["ready", "idle"]);
  // command の init を ready で受けても（center の発言が無くても）busy にしない
  const u = await setup();
  const rows = fixture("failed-background-and-commands");
  const from = rows.findIndex((r) => r.dir === "in" && r.line.message?.content === "/model");
  for (const r of rows.slice(from)) if (r.dir === "out" && r.line.type === "system") await u.step(r);
  assert.deepEqual(u.states, ["ready"]);
  const r = await play("resume-moved-to-background", (_r, i) => i === 1);
  assert.deepEqual(r.states, ["ready"]);
});

test("待機中に permission mode を替えた時の status は idle（作業中と出さない）。turn の途中は running", async () => {
  const t = await play("failed-background-and-commands", (r) => r.line.message?.content === "/compact");
  const last = t.of("status").at(-1)!;
  assert.deepEqual([last.state, last.permissionMode], ["idle", "acceptEdits"]);
  await t.feed({ type: "system", subtype: "init", session_id: "sess-1", permissionMode: "plan" });
  await t.feed({ type: "system", subtype: "status", status: null, permissionMode: "default", session_id: "sess-1" });
  assert.equal(t.of("status").at(-1)!.state, "running");
});

// ---- 画面への status は、旧い管理と同じ数 ----

test("status の event は stream の行の分だけ（turn の始まりに余分な running を足さない）。全 fixture で、順と中身が normalizer の出力と同じ", async () => {
  const names = readdirSync(FIXTURES).flatMap((f) => /^real-(.+)\.jsonl$/.exec(f)?.[1] ?? []);
  assert.ok(names.length >= 10);
  const strip = (e: object) => { const { seq: _s, at: _a, sessionId: _i, ...b } = e as Record<string, unknown>; return b; };
  for (const name of names) {
    const t = await play(name);
    // 旧い管理が hub に入れていた物 = stream の行の normalizer の出力（許可の問いは ask-broker、発言は管理が出す）
    const n = createNormalizer({ sessionId: "" });
    const want = fixture(name).filter((r) => r.dir === "out").flatMap((r) => n.push(classifyStreamLine(r.line))).flatMap((o) => (o.type === "event" ? [strip(o.event)] : []));
    const view = (l: Record<string, unknown>[]) => l.filter((e) => e.kind === "status" || e.kind === "turn_end" || e.kind === "divider");
    assert.deepEqual(view(t.events.map(strip)), view(want), name);
  }
});

// ---- 8: background で起動した道具は、終わりの知らせまで動いている ----

test("#8 background で起動した結果には backgrounded、終わりは同じ toolUseId の task（notification・taskStatus）", async () => {
  const end = async (name: string) => {
    const t = await play(name);
    const launched = t.of("tool_result").filter((e) => e.backgrounded).map((e) => e.toolUseId);
    return launched.map((id) => [id, t.of("task").find((e) => e.phase === "notification" && e.toolUseId === id)?.taskStatus]);
  };
  assert.deepEqual(await end("subagent-background"), [["toolu_1", "completed"]]);
  assert.deepEqual(await end("background-bash"), [["toolu_1", "completed"]]);
  assert.deepEqual(await end("interrupt-idle"), [["toolu_2", "completed"], ["toolu_3", "stopped"]]);
  assert.deepEqual(await end("resume-moved-to-background"), [["toolu_1", "completed"]]);
  assert.deepEqual(await end("failed-background-and-commands"), [["toolu_1", "failed"]]);
  assert.deepEqual(await end("subagent-foreground"), []);
});

test("task の event: 種類・前景か background か・終わり方・subagent の中の物か", async () => {
  const t = await play("interrupt-idle");
  const pick = (e: ConversationEventOf<"task">) => [e.taskId, e.phase, e.taskType, e.backgrounded, e.taskStatus, e.ownedBySubagent];
  assert.deepEqual(t.of("task").map(pick), [
    ["task-1", "started", "local_bash", true, undefined, undefined],
    ["task-2", "started", "local_agent", true, undefined, undefined],
    ["task-3", "started", "local_bash", false, undefined, true],
    ["task-2", "updated", "local_agent", undefined, undefined, undefined],
    ["task-2", "notification", "local_agent", undefined, "stopped", undefined],
    ["task-3", "notification", "local_bash", undefined, "stopped", true],
    ["task-1", "updated", "local_bash", undefined, undefined, undefined],
    ["task-1", "notification", "local_bash", undefined, "completed", undefined],
  ]);
});

const runningSubagent = (r: Row) => r.dir === "out" && sub("task_notification", { task_id: "task-2" })(r.line);

test("#8 process が止まったら、動いていた subagent と子の道具を閉じる（実行中のまま残さない）", async () => {
  const t = await play("subagent-background", runningSubagent);
  assert.deepEqual(t.open(), ["toolu_2"]);
  await t.sup.stop();
  await settle();
  assert.deepEqual(t.open(), []);
  assert.deepEqual(t.of("task").filter((e) => e.phase === "notification").map((e) => [e.toolUseId, e.taskStatus]), [["toolu_1", "stopped"], ["toolu_2", "stopped"]]);
});

test("待機中に subagent だけが動いている時に process が落ちて起き直しても、本体の turn を中断にしない", async () => {
  const t = await play("subagent-background", runningSubagent);
  t.exit();
  for (let i = 0; i < 20 && t.sup.state !== "ready"; i++) await tick();
  await settle();
  assert.equal(t.sup.restarts, 1);
  assert.deepEqual(t.of("turn_end").map((e) => e.result), ["success"]);
  assert.deepEqual(t.open(), []);
  assert.deepEqual(t.view(), { state: "ready", activity: "idle", subagents: 0, tasks: 0 });
});
