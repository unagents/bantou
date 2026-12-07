/**
 * golden に無い文面（session 向けの窓口の道具の説明・スリープの依頼・承認の知らせ）の固定。
 * claude の語で組み立てた出力が、語の部品を入れる前と 1 文字も違わない事を確かめる（task 2.2 の文面）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeText } from "../src/approval-notify.js";
import { CODEX_WORDING } from "../src/agents/codex/wording.js";
import { buildSystemInstructions } from "../src/system-instructions.js";
import { sleepAskText, SLEEP_ASK_TEXT } from "../src/resession.js";
import { registerSessionTools } from "../src/tools.js";
import { expectGolden } from "./helpers/golden.js";

test("claude: session 窓口の道具の説明・スリープの依頼・承認の知らせの固定", () => {
  const described: string[] = [];
  const fake = {
    registerTool: (name: string, cfg: { title?: string; description?: string }) => void described.push(`## ${name}\ntitle: ${cfg.title}\n${cfg.description}`),
  };
  registerSessionTools(fake as never, { remotes: {} as never, owner: "s1", resession: { request: async () => ({}) as never } });
  expectGolden("claude/texts.md", [...described, "## SLEEP_ASK_TEXT", SLEEP_ASK_TEXT, "## noticeText", noticeText({ id: "ap-1" })].join("\n\n"));
});

test("codex: codex の語で組み立てた system 指示の全文の固定と、claude にしか無い語が無い事", () => {
  const ctx = { session: "pm1", memory: true, coordinator: true, resession: true, servers: ["s1"], wording: CODEX_WORDING };
  const text = buildSystemInstructions(ctx);
  assert.ok(!/Agent tool|run_in_background|--continue/.test(text), "claude の語が残っている");
  assert.ok(text.includes("mcp__bantou__*") && text.includes("codex のサブエージェント") && text.includes("codex の裏の command"));
  assert.ok(text.includes("bantou の道具は、最初の一覧に出ない事がある。探してから使う。"));
  assert.ok(!sleepAskText(CODEX_WORDING).includes("claude") && noticeText({ id: "x" }, CODEX_WORDING).includes("mcp__bantou__approval_get"));
  assert.equal(CODEX_WORDING.tool("bantou-messenger", "send_message"), "mcp__bantou_messenger__send_message");
  expectGolden("codex/system-instructions.md", [`# ctx ${JSON.stringify({ ...ctx, wording: "codex" })}`, "<<<", text, ">>>"].join("\n"));
});
