import assert from "node:assert/strict";
import { test } from "node:test";
import { isWorkerArgs } from "@agent-hand/bantou-protocol";
import { launchWorkerArgsOf, splitWorkerArgs, workerArgsIssue } from "../src/worker-args.js";

test("splitWorkerArgs: 空白（スペース・タブ・改行、続く空白）で区切る。空・空白だけは空の配列", () => {
  assert.deepEqual(splitWorkerArgs(""), []);
  assert.deepEqual(splitWorkerArgs("   \t\n "), []);
  assert.deepEqual(splitWorkerArgs("--verbose"), ["--verbose"]);
  assert.deepEqual(splitWorkerArgs("  --a 1\t--b\n2   --c  "), ["--a", "1", "--b", "2", "--c"]);
});

test("splitWorkerArgs: 区切りは ASCII の空白（space・tab・LF・CR）だけ。全角の空白（U+3000）・NBSP は引数の中の文字として残る", () => {
  assert.deepEqual(splitWorkerArgs("--a\r\n1\r--b"), ["--a", "1", "--b"]);
  assert.deepEqual(splitWorkerArgs("--append-system-prompt あ\u3000い"), ["--append-system-prompt", "あ\u3000い"]);
  assert.deepEqual(splitWorkerArgs("--x a\u00a0b"), ["--x", "a\u00a0b"]);
  assert.deepEqual(splitWorkerArgs("\u3000"), ["\u3000"]);
  assert.deepEqual(splitWorkerArgs("\u00a0 \u2003"), ["\u00a0", "\u2003"]);
  assert.deepEqual(splitWorkerArgs("a\u000bb\u000cc"), ["a\u000bb\u000cc"]);
});

test("splitWorkerArgs: '…'・\"…\" で囲んだ所は 1 つの引数（中の空白・もう一方の引用符はそのまま）。`--settings '{\"a\":1}'` は値 1 つ", () => {
  assert.deepEqual(splitWorkerArgs(`--settings '{"a":1}'`), ["--settings", `{"a":1}`]);
  assert.deepEqual(splitWorkerArgs(`--settings '{"a": 1, "b": [1, 2]}' --verbose`), ["--settings", `{"a": 1, "b": [1, 2]}`, "--verbose"]);
  assert.deepEqual(splitWorkerArgs(`--add-dir "/a b/c" --x "it's"`), ["--add-dir", "/a b/c", "--x", "it's"]);
  // 囲みの前後に空白無しで続く文字は同じ引数
  assert.deepEqual(splitWorkerArgs(`--x="a b" pre'mid'post`), ["--x=a b", "premidpost"]);
  // 空の囲みは空の引数 1 つ
  assert.deepEqual(splitWorkerArgs(`--x '' ""`), ["--x", "", ""]);
  // \ は特別扱いしない
  assert.deepEqual(splitWorkerArgs(String.raw`a\ b "c\"`), ["a\\", "b", "c\\"]);
});

test("splitWorkerArgs: 閉じていない引用符・NUL は投げる。workerArgsIssue は理由の文を返す（分けられれば undefined）", () => {
  assert.throws(() => splitWorkerArgs(`--settings '{"a":1}`), /閉じていない/);
  assert.throws(() => splitWorkerArgs(`--x "a`), /閉じていない/);
  assert.throws(() => splitWorkerArgs("a\0b"), /NUL/);
  assert.match(workerArgsIssue(`'`) ?? "", /閉じていない/);
  assert.equal(workerArgsIssue(`--x 'a b'`), undefined);
});

test("launchWorkerArgsOf: 分けた配列は protocol の guard（isWorkerArgs）を通る。文字でない・空・空白だけは undefined（launch に載せない）。分けられない値は投げる", () => {
  const got = launchWorkerArgsOf(`--settings '{"a":1}' --verbose`);
  assert.deepEqual(got, ["--settings", `{"a":1}`, "--verbose"]);
  assert.ok(isWorkerArgs(got));
  for (const v of [undefined, null, 3, ["--x"], "", "  "]) assert.equal(launchWorkerArgsOf(v), undefined, JSON.stringify(v));
  assert.throws(() => launchWorkerArgsOf("'"), /launch を送れない/);
});
