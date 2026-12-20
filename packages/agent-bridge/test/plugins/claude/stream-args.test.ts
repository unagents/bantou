import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildClaudeStreamArgs, claudeStreamOptsFromArgs } from "../../../src/plugins/claude/stream-args.ts";
import { STREAM_CASES, FROM_ARGS_CASES } from "./stream-args-cases.ts";

const golden = JSON.parse(readFileSync(new URL("./golden/stream-args.json", import.meta.url), "utf8"));

test("stream の引数は移す前の出力と 1 字も変わらない", () => {
  for (const [k, v] of Object.entries(STREAM_CASES)) assert.deepEqual(buildClaudeStreamArgs(v as never), golden.stream[k], k);
  assert.equal(Object.keys(STREAM_CASES).length, Object.keys(golden.stream).length);
});
test("TUI の引数から stream の引数を抜く結果も変わらない", () => {
  for (const [k, v] of Object.entries(FROM_ARGS_CASES)) assert.deepEqual(claudeStreamOptsFromArgs(v), golden.fromArgs[k], k);
  assert.equal(Object.keys(FROM_ARGS_CASES).length, Object.keys(golden.fromArgs).length);
});
