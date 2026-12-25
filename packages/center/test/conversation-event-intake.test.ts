/**
 * 会話の event を hub へ入れる共通の口（src/conversation/event-intake.ts）の単体の test（#198）。
 *   hub へ入れるのは take の 1 か所。body は at・sessionId を 1 回だけ付けて take へ渡す。付与済みの出力は付け直さない。
 *   残りの追跡は trackOpen の時だけ。進行中の差分（partial）はそのまま hub へ渡る。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConversationHub } from "../src/conversation/conversation-hub.js";
import type { NormalizedOutput } from "../src/conversation/normalize.js";
import type { ConversationEventBody } from "../src/conversation/types.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createEventIntake } from "../src/conversation/event-intake.js";

type Seen = { kind: string; at?: unknown; sessionId?: unknown; toolUseId?: unknown; outcome?: unknown; isError?: unknown; parentToolUseId?: unknown };

function setup(trackOpen = true) {
  const real = createConversationHub({ budget: createBufferBudget({ epoch: "ep1" }) });
  // hub へ入った物（push の 1 回の呼び出しごと）をそのまま覚える
  const pushes: NormalizedOutput[][] = [];
  const hub = new Proxy(real, {
    get(t, k) {
      if (k !== "push") return Reflect.get(t, k, t);
      return (session: string, output: NormalizedOutput | NormalizedOutput[]) => {
        pushes.push(Array.isArray(output) ? [...output] : [output]);
        return t.push(session, output);
      };
    },
  }) as ConversationHub;
  let clock = 1000;
  let sid = "s1";
  const intake = createEventIntake({ hub, session: "sess", now: () => clock, sessionId: () => sid, ...(trackOpen ? { trackOpen: true } : {}) });
  const events = () => real.page("sess", { latest: true }, 200).events as unknown as Seen[];
  const pushedEvents = () => pushes.flat().filter((x) => x.type === "event").map((x) => (x as { event: unknown }).event as Seen);
  const b = (v: Record<string, unknown>) => v as unknown as ConversationEventBody;
  const out = (v: Record<string, unknown>) => ({ type: "event", event: v }) as unknown as NormalizedOutput;
  return { intake, events, pushes, pushedEvents, b, out, setClock: (v: number) => { clock = v; }, setSid: (v: string) => { sid = v; } };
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

test("take: 付与済みの at・sessionId を付け直さない", () => {
  const t = setup();
  t.intake.take([t.out({ kind: "assistant_block", block: "text", text: "a", at: 5, sessionId: "given" })]);
  const e = t.events().filter((x) => x.kind === "assistant_block");
  assert.deepEqual(e.map((x) => [x.at, x.sessionId]), [[5, "given"]]);
});

test("body と take は同じ取り込みを通る: 道具の event は hub に 1 回だけ入り、どちらから入った物も同じ所で数えて、残った物だけを 1 回閉じる", () => {
  const t = setup();
  // 付与済みの出力の道: 開いたまま
  t.intake.take([t.out({ kind: "tool_call", toolUseId: "tu-out", name: "Bash", input: {}, at: 5, sessionId: "given" })]);
  // body の道: 1 つは終わり、1 つは開いたまま（呼ぶ側は追跡を別に呼ばない）
  t.intake.body(t.b({ kind: "tool_call", toolUseId: "tu-done", name: "Bash", input: {} }));
  t.intake.body(t.b({ kind: "tool_result", toolUseId: "tu-done", content: "ok", isError: false }));
  t.intake.body(t.b({ kind: "tool_call", toolUseId: "tu-body", name: "Bash", input: {} }));
  // 入れた 4 件は、hub へ 1 回ずつ入っている
  assert.equal(t.pushes.length, 4);
  assert.deepEqual(t.pushedEvents().map((x) => [x.kind, x.toolUseId]), [["tool_call", "tu-out"], ["tool_call", "tu-done"], ["tool_result", "tu-done"], ["tool_call", "tu-body"]]);
  assert.equal(t.events().filter((x) => x.kind === "tool_call").length, 3);
  assert.equal(t.events().filter((x) => x.kind === "tool_result").length, 1);
  t.intake.closeLeftovers("stopped");
  const closed = () => t.events().filter((x) => x.kind === "tool_result" && x.outcome === "interrupted");
  assert.deepEqual(closed().map((x) => x.toolUseId).sort(), ["tu-body", "tu-out"]);
  for (const x of closed()) {
    assert.equal(x.isError, true);
    assert.equal(x.at, 1000);
    assert.equal(x.sessionId, "s1");
  }
  // 閉じる event も同じ取り込みを通り、1 回ずつ入る
  assert.equal(t.pushes.length, 6);
  t.intake.closeLeftovers("stopped");
  assert.equal(closed().length, 2);
  assert.equal(t.pushes.length, 6);
});

test("turn_end: 本体の道具は turn と一緒に終わり、親を持つ道具は残る", () => {
  const t = setup();
  t.intake.take([
    t.out({ kind: "tool_call", toolUseId: "tu-main", name: "Bash", input: {}, at: 5, sessionId: "given" }),
    t.out({ kind: "tool_call", toolUseId: "tu-child", name: "Bash", input: {}, parentToolUseId: "tu-parent", at: 6, sessionId: "given" }),
    t.out({ kind: "turn_end", result: "success", at: 7, sessionId: "given" }),
  ]);
  t.intake.closeLeftovers("stopped");
  const closed = t.events().filter((x) => x.kind === "tool_result" && x.outcome === "interrupted");
  assert.deepEqual(closed.map((x) => [x.toolUseId, x.parentToolUseId]), [["tu-child", "tu-parent"]]);
});

test("partial: 進行中の差分は、確定の event と同じ 1 回の取り込みで、そのまま hub へ渡る", () => {
  const t = setup();
  const partial = { type: "partial", partial: { kind: "partial", sessionId: "given", messageId: "m1", index: 0, textDelta: "x" } } as NormalizedOutput;
  const event = t.out({ kind: "assistant_block", block: "text", text: "x", at: 5, sessionId: "given" });
  t.intake.take([partial, event]);
  assert.equal(t.pushes.length, 1);
  assert.deepEqual(t.pushes[0], [partial, event]);
  assert.deepEqual(t.pushes[0][0], { type: "partial", partial: { kind: "partial", sessionId: "given", messageId: "m1", index: 0, textDelta: "x" } });
  assert.equal(t.events().filter((x) => x.kind === "assistant_block").length, 1);
});

test("trackOpen なし（jai）: 同じ取り込みを通って hub に 1 回入るが、残りは覚えず、closeLeftovers は何も足さない", () => {
  const t = setup(false);
  t.intake.take([t.out({ kind: "tool_call", toolUseId: "tu-jai", name: "Bash", input: {}, at: 5, sessionId: "given" })]);
  assert.equal(t.pushes.length, 1);
  t.intake.closeLeftovers("stopped");
  assert.equal(t.pushes.length, 1);
  assert.equal(t.events().filter((x) => x.kind === "tool_result").length, 0);
});
