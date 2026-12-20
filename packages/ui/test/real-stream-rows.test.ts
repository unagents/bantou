// 本物の claude の並び（center の fixtures/conversation/real-*.jsonl）を normalize に通した event を、rowsOf → groupToolRuns に流した結果を確かめる。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createNormalizer } from "../../center/src/conversation/normalize";
import { rowsOf, taskProgressOf } from "../composables/conversationView";
import { groupToolRuns, runBackgroundOf, runDeniedOf, runFailedOf, runInterruptedOf, runRunningOf } from "../composables/toolRun";
import type { ConversationEvent } from "../types/conversation";

const DIR = join(import.meta.dirname, "..", "..", "agent-bridge", "test", "plugins", "claude", "fixtures", "conversation");
function eventsOf(name: string): ConversationEvent[] {
  const n = createNormalizer({ sessionId: "s", now: () => 1 });
  const out: ConversationEvent[] = [];
  let seq = 0;
  for (const l of readFileSync(join(DIR, `real-${name}.jsonl`), "utf8").trim().split("\n")) {
    const row = JSON.parse(l) as { dir: string; line: unknown };
    if (row.dir !== "out") continue;
    for (const o of n.pushText(JSON.stringify(row.line))) if (o.type === "event") out.push({ ...o.event, seq: ++seq } as ConversationEvent);
  }
  return out;
}
const runsOf = (name: string) => groupToolRuns(rowsOf(eventsOf(name))).filter((r) => r.type === "toolrun") as Extract<ReturnType<typeof groupToolRuns>[number], { type: "toolrun" }>[];
const stateOf = (name: string) => {
  const items = runsOf(name).flatMap((r) => r.items);
  return { failed: runFailedOf(items), denied: runDeniedOf(items), interrupted: runInterruptedOf(items), running: runRunningOf(items)?.key ?? null, background: runBackgroundOf(items) };
};
const tasksOf = (name: string) => {
  const rows = groupToolRuns(rowsOf(eventsOf(name)));
  return rows.flatMap((r) => (r.type === "toolrun" ? (r.tasks ?? []) : r.type === "event" && r.event.kind === "notice" && r.event.code === "task" ? [{ key: r.key, text: r.event.text, danger: true }] : []));
};

describe("real stream rows", () => {
  test("interrupt during Bash: 中断（失敗でも断りでもない）", () => {
    assert.deepEqual(stateOf("interrupt-bash"), { failed: 0, denied: 0, interrupted: 1, running: null, background: 0 });
  });
  test("denied: 許可しなかった", () => {
    const s = stateOf("denied");
    assert.equal(s.denied, 2);
    assert.equal(s.failed, 0);
  });
  test("background Bash: 起動の結果の後も「裏で 1」、終わりで 0。終わりの文は「裏の作業が終わった」", () => {
    const evs = eventsOf("background-bash");
    const upToStart = evs.slice(0, evs.findIndex((e) => e.kind === "turn_end") + 1);
    const items = (groupToolRuns(rowsOf(upToStart)).find((r) => r.type === "toolrun") as { items: Extract<ReturnType<typeof groupToolRuns>[number], { type: "toolrun" }>["items"] }).items;
    assert.equal(runBackgroundOf(items), 1);
    assert.equal(runRunningOf(items), null, "前景の動いている印は裏の物で回さない");
    const end = stateOf("background-bash");
    assert.equal(end.background, 0);
  });
  test("failed background Bash: 裏の作業が失敗", () => {
    const t = tasksOf("failed-background-and-commands");
    assert.ok(t.some((x) => x.danger && x.text.startsWith("裏の作業が失敗")), JSON.stringify(t));
  });
  test("background subagent: サブエージェントと書く", () => {
    const rows = rowsOf(eventsOf("subagent-background"));
    const sub = rows.find((r) => r.type === "subagent") as { tasks: { phase: string; taskStatus?: string; taskType?: string }[] };
    assert.equal(taskProgressOf(sub.tasks as never)?.startsWith("裏のサブエージェントが終わった"), true, String(taskProgressOf(sub.tasks as never)));
  });
  test("foreground Bash over 3s (task event, not backgrounded): 裏の作業の行を出さない", () => {
    assert.deepEqual(tasksOf("interrupt-bash"), []);
    assert.deepEqual(tasksOf("subagent-foreground"), []);
  });
  test("foreground Bash over 3s: 終わり方が completed / failed / stopped のどれでも、移る前（backgrounded false）の物は「裏の作業が…」を出さない", () => {
    const evs = eventsOf("interrupt-bash");
    const note = evs.findIndex((e) => e.kind === "task" && e.phase === "notification");
    assert.ok(evs.some((e) => e.kind === "task" && e.phase === "started" && e.backgrounded === false), "前景で始まった task が在る");
    assert.ok(note >= 0);
    for (const taskStatus of ["completed", "failed", "stopped"]) {
      const mutated = evs.map((e, i) => (i === note ? ({ ...e, taskStatus } as ConversationEvent) : e));
      const rows = groupToolRuns(rowsOf(mutated));
      const texts = rows.flatMap((r) => (r.type === "toolrun" ? (r.tasks ?? []).map((t) => t.text) : r.type === "event" && r.event.kind === "notice" ? [r.event.text] : []));
      assert.deepEqual(texts.filter((t) => t.startsWith("裏の作業")), [], taskStatus);
    }
  });
  test("裏の Bash が終わった（run が続く間）: 裏の作業が終わった、subagent 内の物は出さない", () => {
    const evs = eventsOf("background-bash");
    const start = evs.findIndex((e) => e.kind === "task");
    const call = evs.find((e) => e.kind === "tool_call")!;
    const res = evs.find((e) => e.kind === "tool_result")!;
    const note = evs.find((e) => e.kind === "task" && e.phase === "notification")!;
    const rows = groupToolRuns(rowsOf([call, evs[start]!, res, note].map((e, i) => ({ ...e, seq: i + 1 }) as ConversationEvent)));
    const run = rows[0] as { tasks: { text: string }[] };
    assert.deepEqual(run.tasks.map((t) => t.text.startsWith("裏の作業が終わった")), [true]);
    const owned = { ...note, ownedBySubagent: true, seq: 9 } as ConversationEvent;
    assert.equal((groupToolRuns(rowsOf([call, evs[start]!, res, owned])) [0] as { tasks?: unknown[] }).tasks, undefined);
  });
  test("/compact は区切りだけ、/clear は区切り", () => {
    const rows = rowsOf(eventsOf("failed-background-and-commands"));
    const text = JSON.stringify(rows);
    assert.ok(!text.includes("This session is being continued"));
    assert.ok(!text.includes("conversation_reset"));
    const dividers = rows.flatMap((r) => (r.type === "event" && r.event.kind === "divider" ? [r.event.reason] : []));
    assert.deepEqual(dividers, ["compact", "clear"]);
  });
});
