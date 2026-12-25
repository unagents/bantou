import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildClaudeStreamArgs } from "../../../src/plugins/claude/stream-args.ts";
import { STREAM_CASES } from "./stream-args-cases.ts";

const golden = JSON.parse(readFileSync(new URL("./golden/stream-args.json", import.meta.url), "utf8"));

test("stream の引数は移す前の出力と 1 字も変わらない", () => {
  for (const [k, v] of Object.entries(STREAM_CASES)) assert.deepEqual(buildClaudeStreamArgs(v as never), golden.stream[k], k);
  assert.equal(Object.keys(STREAM_CASES).length, Object.keys(golden.stream).length);
});
// TUI の argv を読み直す claudeStreamOptsFromArgs は Issue #126 で src から外した。
// golden の fromArgs は、center の試験専用 oracle（packages/center/test/helpers/legacy-argv-oracle.ts）が旧実装と同じである事の確認に使う。
