/** JAI の文から思考を分ける部品（src/agents/jai/think-split.ts）の test。タグは file にそのまま書かず、組み立てる。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createThinkSplitter } from "../../../src/plugins/jai/think-split.ts";

const O = "<" + "think>";
const C = "<" + "/think>";

type Got = { text: string; thinking: string; marks: string };

function split(chunks: string[]): Got {
  const s = createThinkSplitter();
  const pieces = [...chunks.flatMap((c) => s.push(c)), ...s.end()];
  const got: Got = { text: "", thinking: "", marks: "" };
  for (const p of pieces) {
    if (p.kind === "text") got.text += p.text;
    else if (p.kind === "thinking") got.thinking += p.text;
    else got.marks += p.kind === "open" ? "o" : "c";
  }
  return got;
}

const PLAIN = "a < b と <" + "thi の文";
const OTHER = "<" + "thinking>x<" + "/thinking>";
const CASES: [string, string, Got][] = [
  ["タグ無し", PLAIN, { text: PLAIN, thinking: "", marks: "" }],
  ["先頭", `${O}plan${C}answer`, { text: "answer", thinking: "plan", marks: "oc" }],
  ["途中と複数", `a${O}p1${C}b${O}p2${C}c`, { text: "abc", thinking: "p1p2", marks: "ococ" }],
  ["入れ子", `${O}p1${O}p2${C}p3${C}body`, { text: "body", thinking: "p1p2p3", marks: "oc" }],
  ["閉じ忘れ", `head${O}plan`, { text: "head", thinking: "plan", marks: "oc" }],
  ["閉じだけ余る", `a${C}b`, { text: "ab", thinking: "", marks: "" }],
  ["タグの頭で終わる", "abc<" + "thi", { text: "abc<" + "thi", thinking: "", marks: "" }],
  ["思考の中の不等号", `${O}a < b </x${C}c`, { text: "c", thinking: "a < b </x", marks: "oc" }],
  ["大文字", `${O.toUpperCase()}p${C.toUpperCase()}x`, { text: "x", thinking: "p", marks: "oc" }],
  ["名前の違うタグ", OTHER, { text: OTHER, thinking: "", marks: "" }],
];

for (const [name, input, want] of CASES) {
  test(`think-split: ${name}（まとめて・1 文字ずつ・2 つに割った全ての位置で同じ結果）`, () => {
    assert.deepEqual(split([input]), want);
    assert.deepEqual(split([...input]), want);
    for (let i = 1; i < input.length; i++) assert.deepEqual(split([input.slice(0, i), input.slice(i)]), want, `split at ${i}`);
  });
}

test("think-split: end() の後は新しい文として扱う（閉じ忘れを次へ持ち越さない）", () => {
  const s = createThinkSplitter();
  s.push(`${O}plan`);
  assert.deepEqual(s.end(), [{ kind: "close" }]);
  assert.deepEqual(s.push("next"), [{ kind: "text", text: "next" }]);
  assert.deepEqual(s.end(), []);
});
