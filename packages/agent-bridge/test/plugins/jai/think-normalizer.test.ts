/**
 * JAI の normalizer の思考（think タグ）の扱い（src/agents/jai/normalizer.ts）。子 process は起こさず、event を直に入れる。
 * この file にタグをそのまま書かない（JAI の session がこの file を読むと、タグが思考の区切りとして働く）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { JaiEvent } from "../../../src/plugins/jai/sdk-types.ts";
import { createJaiNormalizer } from "../../../src/plugins/jai/normalizer.ts";
import type { NormalizedOutput } from "@agent-hand/bantou-agent-bridge/runtime/normalize";

const O = "<" + "think>";
const C = "<" + "/think>";

function mk() {
  const n = createJaiNormalizer({ sessionId: "s", now: () => 0 });
  const out: NormalizedOutput[] = [];
  let seq = 0;
  const push = (e: Record<string, unknown>) => {
    out.push(...n.push({ runId: "r1", seq: seq++, ...e } as unknown as JaiEvent));
  };
  const blocks = () => out.flatMap((o) => (o.type === "event" && o.event.kind === "assistant_block" ? [[o.event.block, o.event.text, o.event.parentToolUseId ?? null]] : []));
  const parts = () => out.flatMap((o) => (o.type === "partial" ? [o.partial] : []));
  const kinds = () => out.map((o) => (o.type === "event" ? o.event.kind : "partial"));
  return { n, out, push, blocks, parts, kinds };
}

/** main の 1 run（delta を順に入れ、run.completed で終える）。 */
function run(deltas: string[], final = "") {
  const t = mk();
  t.push({ type: "run.started", inputIds: ["i"] });
  t.push({ type: "turn.started", turnId: "t1" });
  for (const d of deltas) t.push({ type: "text.delta", turnId: "t1", text: d });
  t.push({ type: "run.completed", text: final, inputIds: ["i"] });
  return t;
}

const noTag = (t: ReturnType<typeof mk>) => assert.equal(JSON.stringify(t.out).toLowerCase().includes("think>"), false, JSON.stringify(t.out));

test("思考は thinking の block に、本文は text の block に分かれ、タグはどこにも出ない", () => {
  const t = run([O, "plan", C, "\n\nanswer"], `${O}plan${C}\n\nanswer`);
  assert.deepEqual(t.blocks(), [["thinking", "plan", null], ["text", "answer", null]]);
  noTag(t);
  assert.equal(t.kinds().at(-1), "turn_end");
});

test("思考の始まりで「考え中」の partial（thinking、文は空）を出し、同じ messageId:index の thinking の block で終える", () => {
  const t = run([O, "plan", C, "answer"]);
  const parts = t.parts();
  assert.deepEqual(parts.map((p) => [p.index, p.textDelta, p.thinking ?? false]), [[0, "", true], [1, "answer", false]]);
  const think = t.out.find((o) => o.type === "event" && o.event.kind === "assistant_block" && o.event.block === "thinking");
  assert.ok(think && think.type === "event" && think.event.kind === "assistant_block");
  assert.deepEqual([think.event.messageId, think.event.index], [parts[0]!.messageId, parts[0]!.index]);
  // 考え中 → thinking の確定 → 本文の partial → 本文の確定 → turn_end
  assert.deepEqual(t.kinds(), ["status", "partial", "assistant_block", "partial", "assistant_block", "turn_end"]);
});

test("思考の間、partials() は「考え中」だけを返す（思考の文は返さない）", () => {
  const t = mk();
  t.push({ type: "run.started", inputIds: ["i"] });
  t.push({ type: "turn.started", turnId: "t1" });
  t.push({ type: "text.delta", turnId: "t1", text: `${O}secret plan` });
  assert.deepEqual(t.n.partials().map((p) => [p.textDelta, p.thinking ?? false]), [["", true]]);
  t.push({ type: "text.delta", turnId: "t1", text: `${C}answer` });
  assert.deepEqual(t.n.partials().map((p) => [p.textDelta, p.thinking ?? false]), [["answer", false]]);
  t.push({ type: "run.completed", text: "", inputIds: ["i"] });
  assert.deepEqual(t.n.partials(), []);
});

test("タグが delta の境目で割れても同じ結果（1 文字ずつ届く場合）", () => {
  const whole = `${O}plan a${C}\n\nanswer ${O}more${C} end`;
  const one = run([whole]);
  const chars = run([...whole]);
  const want = [["thinking", "plan a", null], ["text", "answer ", null], ["thinking", "more", null], ["text", "end", null]];
  assert.deepEqual(one.blocks(), want);
  assert.deepEqual(chars.blocks(), want);
  noTag(one);
  noTag(chars);
  // 進行中の本文も、足し合わせると確定と同じ
  const joined = (t: ReturnType<typeof mk>, index: number) => t.parts().filter((p) => p.index === index).map((p) => p.textDelta).join("");
  assert.equal(joined(chars, 1), "answer ");
  assert.equal(joined(chars, 3), "end");
  assert.equal(joined(chars, 0), "");
  assert.equal(joined(chars, 2), "");
});

test("思考が複数・途中に在る", () => {
  const t = run([`a ${O}x${C} b ${O}y${C} c`]);
  assert.deepEqual(t.blocks(), [["text", "a ", null], ["thinking", "x", null], ["text", "b ", null], ["thinking", "y", null], ["text", "c", null]]);
  noTag(t);
});

test("入れ子は 1 つの思考にまとめる", () => {
  const t = run([`${O}a${O}b${C}c${C}d`]);
  assert.deepEqual(t.blocks(), [["thinking", "abc", null], ["text", "d", null]]);
  noTag(t);
});

test("閉じ忘れは run の終わりで閉じる（本文には出ない）", () => {
  const t = run([`${O}never `, "closed"], `${O}never closed`);
  assert.deepEqual(t.blocks(), [["thinking", "never closed", null]]);
  noTag(t);
  assert.equal(t.kinds().at(-1), "turn_end");
});

test("閉じだけ余ったタグは捨てる", () => {
  const t = run(["a", C, "b"]);
  assert.deepEqual(t.blocks(), [["text", "ab", null]]);
  noTag(t);
});

test("思考だけの応答は、空の本文の行を作らない（前後の空白だけの文も捨てる）", () => {
  const t = run(["\n", O, "only", C, "\n\n"], `${O}only${C}`);
  assert.deepEqual(t.blocks(), [["thinking", "only", null]]);
  assert.deepEqual(t.parts().map((p) => [p.textDelta, p.thinking ?? false]), [["", true]]);
});

test("delta が 1 つも無い時の run.completed の text も分ける（確定だけを出す）", () => {
  const t = run([], `${O}p${C}\nfinal`);
  assert.deepEqual(t.blocks(), [["thinking", "p", null], ["text", "final", null]]);
  assert.deepEqual(t.parts(), []);
  noTag(t);
});

test("サブエージェントの文も分ける（親つきの block。partial は出さない）", () => {
  const t = mk();
  t.push({ type: "run.started", inputIds: ["i"] });
  t.push({ type: "turn.started", turnId: "t1" });
  t.push({ type: "subrun.started", subrunId: "s1", role: "coder" });
  t.push({ type: "turn.started", turnId: "t9", subrunId: "s1" });
  for (const ch of `${O}sp${C}sub answer`) t.push({ type: "text.delta", turnId: "t9", subrunId: "s1", text: ch });
  t.push({ type: "subrun.finished", subrunId: "s1", role: "coder" });
  t.push({ type: "run.completed", text: "", inputIds: ["i"] });
  assert.deepEqual(t.blocks(), [["thinking", "sp", "s1"], ["text", "sub answer", "s1"]]);
  assert.deepEqual(t.parts(), []);
  noTag(t);
});

test("思考の途中で道具が来たら、思考を閉じてから tool_call を出す", () => {
  const t = mk();
  t.push({ type: "run.started", inputIds: ["i"] });
  t.push({ type: "turn.started", turnId: "t1" });
  t.push({ type: "text.delta", turnId: "t1", text: `${O}plan` });
  t.push({ type: "tool.started", toolUseID: "c1", toolName: "read" });
  assert.deepEqual(t.kinds(), ["status", "partial", "assistant_block", "tool_call"]);
  assert.deepEqual(t.blocks(), [["thinking", "plan", null]]);
  assert.deepEqual(t.n.partials(), []);
});

test("閉じ忘れの思考は次の run に持ち越さない", () => {
  const t = mk();
  t.push({ type: "run.started", inputIds: ["i"] });
  t.push({ type: "turn.started", turnId: "t1" });
  t.push({ type: "text.delta", turnId: "t1", text: `${O}open` });
  t.push({ type: "run.cancelled", inputIds: ["i"] });
  t.push({ type: "run.started", runId: "r2", inputIds: ["j"] });
  t.push({ type: "turn.started", runId: "r2", turnId: "t2" });
  t.push({ type: "text.delta", runId: "r2", turnId: "t2", text: "plain" });
  t.push({ type: "run.completed", runId: "r2", text: "plain", inputIds: ["j"] });
  assert.deepEqual(t.blocks(), [["thinking", "open", null], ["text", "plain", null]]);
});

test("タグの無い応答は変わらない（「<」を含む文もそのまま）", () => {
  const t = run(["hello ", "world x <", " y <b> <thin", "g>"], "ignored");
  assert.deepEqual(t.blocks(), [["text", "hello world x < y <b> <thing>", null]]);
  assert.equal(t.parts().map((p) => p.textDelta).join(""), "hello world x < y <b> <thing>");
  assert.equal(t.parts().some((p) => p.thinking), false);
});
