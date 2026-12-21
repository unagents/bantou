/**
 * 思考の分け方（Issue #1 の直し）を通す所は normalizer の 1 か所だけ（二重に通さない・通し忘れない）。
 * この file にタグをそのまま書かない（JAI の session がこの file を読むと、タグが思考の区切りとして働く）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { JaiEvent } from "../../../src/plugins/jai/sdk-types.ts";
import type { NormalizedOutput } from "@agent-hand/bantou-agent-bridge/runtime/normalize";
import { createJaiNormalizer } from "../../../src/plugins/jai/normalizer.ts";

const O = "<" + "think>";
const C = "<" + "/think>";
const PKGS = join(import.meta.dirname, "..", "..", "..", "..");

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    if (n === "node_modules" || n === "dist" || n.startsWith(".")) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });

test("think-split を使うのは normalizer.ts だけ（plugin と center の src）", () => {
  const users = [join(PKGS, "agent-bridge", "src", "plugins"), join(PKGS, "center", "src")]
    .flatMap(files)
    .filter((f) => /think-split|createThinkSplitter/.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(PKGS.length + 1));
  // index.ts と center の think-split.ts は再 export だけ。本体と使う所は plugin
  assert.deepEqual(users.sort(), ["agent-bridge/src/plugins/jai/index.ts", "agent-bridge/src/plugins/jai/normalizer.ts", "agent-bridge/src/plugins/jai/think-split.ts", "center/src/agents/jai/think-split.ts"]);
  assert.equal(readFileSync(join(PKGS, "center", "src", "agents", "jai", "think-split.ts"), "utf8").includes("createThinkSplitter("), false);
});

const feed = (deltas: string[], final: string) => {
  const n = createJaiNormalizer({ sessionId: "s", now: () => 0 });
  const out: NormalizedOutput[] = [];
  let seq = 0;
  const push = (e: Record<string, unknown>) => out.push(...n.push({ runId: "r", seq: seq++, ...e } as unknown as JaiEvent));
  push({ type: "run.started", inputIds: ["i"] });
  push({ type: "turn.started", turnId: "t" });
  for (const d of deltas) push({ type: "text.delta", turnId: "t", text: d });
  push({ type: "run.completed", text: final, inputIds: ["i"] });
  return out;
};

test("worker（1 run）と対話は同じ normalizer を通る: 同じ入力は同じ出力で、タグはどちらにも出ない", () => {
  const text = `a${O}b${C}c`;
  const frags = [...text].map((c) => c);
  const whole = feed([text], text);
  const split = feed(frags, text);
  const doneOnly = feed([], text);
  const blocks = (o: ReturnType<typeof feed>) => o.flatMap((x) => (x.type === "event" && x.event.kind === "assistant_block" ? [[x.event.block, x.event.text]] : []));
  assert.deepEqual(blocks(whole), blocks(split));
  assert.deepEqual(blocks(whole), blocks(doneOnly));
  assert.equal(JSON.stringify([whole, split, doneOnly]).toLowerCase().includes("think>"), false);
  assert.deepEqual(feed(["plain"], "plain").flatMap((x) => (x.type === "event" && x.event.kind === "assistant_block" ? [x.event.text] : [])), ["plain"]);
});
