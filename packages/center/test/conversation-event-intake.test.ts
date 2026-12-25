/**
 * 会話の event を hub へ入れる共通の口（src/conversation/event-intake.ts）の単体の test（#198）。
 *   body は at・sessionId を 1 回だけ付ける。outputs は付け直さない。どちらの道から入った道具も同じ所で数え、残った物だけを閉じる。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NormalizedOutput } from "../src/conversation/normalize.js";
import type { ConversationEventBody } from "../src/conversation/types.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createEventIntake } from "../src/conversation/event-intake.js";

type Seen = { kind: string; at?: unknown; sessionId?: unknown; toolUseId?: unknown; outcome?: unknown; isError?: unknown; parentToolUseId?: unknown };

function setup() {
  const hub = createConversationHub({ budget: createBufferBudget({ epoch: "ep1" }) });
  let clock = 1000;
  let sid = "s1";
  const intake = createEventIntake({ hub, session: "sess", now: () => clock, sessionId: () => sid });
  const events = () => hub.page("sess", { latest: true }, 200).events as unknown as Seen[];
  const b = (v: Record<string, unknown>) => v as unknown as ConversationEventBody;
  const out = (v: Record<string, unknown>) => ({ type: "event", event: v }) as unknown as NormalizedOutput;
  return { intake, events, b, out, setClock: (v: number) => { clock = v; }, setSid: (v: string) => { sid = v; } };
}

test("body: at・sessionId を付けて hub へ入れる。会話の id は呼ぶ度に読む", () => {
  const t = setup();
  t.intake.body(t.b({ kind: "assistant_block", block: "text", text: "a" }));
  t.setClock(2000);
  t.setSid("s2");
  t.intake.body(t.b({ kind: "assistant_block", block: "text", text: "b" }));
  const e = t.events().filter((x) => x.kind === "assistant_block");
  assert.deepEqual(e.map((x) => [x.at, x.sessionId]), [[1000, "s1"], [2000, "s2"]]);
});

test("outputs: 付与済みの at・sessionId を付け直さない", () => {
  const t = setup();
  t.intake.outputs([t.out({ kind: "assistant_block", block: "text", text: "a", at: 5, sessionId: "given" })]);
  const e = t.events().filter((x) => x.kind === "assistant_block");
  assert.deepEqual(e.map((x) => [x.at, x.sessionId]), [[5, "given"]]);
});

test("closeLeftovers: どちらの道から入った道具も数え、終わっていない物だけを 1 回閉じる", () => {
  const t = setup();
  // outputs の道: 開いたまま
  t.intake.outputs([t.out({ kind: "tool_call", toolUseId: "tu-out", name: "Bash", input: {}, at: 5, sessionId: "given" })]);
  // body の道（track してから入れる）: 1 つは終わり、1 つは開いたまま
  for (const e of [
    t.b({ kind: "tool_call", toolUseId: "tu-done", name: "Bash", input: {} }),
    t.b({ kind: "tool_result", toolUseId: "tu-done", content: "ok", isError: false }),
    t.b({ kind: "tool_call", toolUseId: "tu-body", name: "Bash", input: {} }),
  ]) {
    t.intake.track(e);
    t.intake.body(e);
  }
  t.intake.closeLeftovers("stopped");
  const closed = () => t.events().filter((x) => x.kind === "tool_result" && x.outcome === "interrupted");
  assert.deepEqual(closed().map((x) => x.toolUseId).sort(), ["tu-body", "tu-out"]);
  for (const x of closed()) {
    assert.equal(x.isError, true);
    assert.equal(x.at, 1000);
    assert.equal(x.sessionId, "s1");
  }
  t.intake.closeLeftovers("stopped");
  assert.equal(closed().length, 2);
});

test("turn_end: 本体の道具は turn と一緒に終わり、親を持つ道具は残る", () => {
  const t = setup();
  t.intake.outputs([
    t.out({ kind: "tool_call", toolUseId: "tu-main", name: "Bash", input: {}, at: 5, sessionId: "given" }),
    t.out({ kind: "tool_call", toolUseId: "tu-child", name: "Bash", input: {}, parentToolUseId: "tu-parent", at: 6, sessionId: "given" }),
    t.out({ kind: "turn_end", result: "success", at: 7, sessionId: "given" }),
  ]);
  t.intake.closeLeftovers("stopped");
  const closed = t.events().filter((x) => x.kind === "tool_result" && x.outcome === "interrupted");
  assert.deepEqual(closed.map((x) => [x.toolUseId, x.parentToolUseId]), [["tu-child", "tu-parent"]]);
});
