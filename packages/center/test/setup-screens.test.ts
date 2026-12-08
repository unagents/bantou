import assert from "node:assert/strict";
import { test } from "node:test";
import { SETUP_SCREENS } from "../src/agents/claude/setup-screens.js";
import { createClaudeScreen, matchesSetupScreen } from "../src/agents/claude/screen.js";

const strip = (t: string): string => t.replace(/\s+/g, "");
const hit = (t: string): boolean => SETUP_SCREENS.some((s) => matchesSetupScreen(strip(t), s));

const ACCOUNT = "  This session belongs to another account\n\n  Started as    another account\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n";
const ORG = "  This session belongs to another organization\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n    Continue, and don't ask again for acme\n\n  Enter to confirm · Esc to exit\n";

test("続きの会話の持ち主の確認: 実物の画面（account は選択肢 3 つ・organization は 4 つ）に当たる。字抜けも許す", () => {
  assert.equal(hit(ACCOUNT), true);
  assert.equal(hit(ORG), true);
  assert.equal(hit(ACCOUNT.replace("belongs to another", "belongs to anot er").replace("Exit Claude Code", "Exit Claue Cde").replace("Enter to confirm", "Enter to cnfim")), true);
});

test("続きの会話の持ち主の確認: 本文に題の文が在るだけでは当てない（選択肢の文・末尾の案内が題の後に続く時だけ）", () => {
  assert.equal(hit("The text 'This session belongs to another account' is shown when you resume."), false);
  assert.equal(hit("This session belongs to another account\n❯ Exit Claude Code\n"), false);
  assert.equal(hit("Enter to confirm\nExit Claude Code\nThis session belongs to another account\n"), false);
});

test("画面は分割して届いても当たる。本文だけの画面では screen-block を出さない", () => {
  const feed = (chunks: string[]) => {
    const r = createClaudeScreen({ autoConsent: false });
    const out: string[] = [];
    chunks.forEach((c, i) => out.push(...r.feed({ text: c } as never, i).map((e) => e.type)));
    return out;
  };
  assert.ok(feed(ACCOUNT.match(/[\s\S]{1,17}/g)!).includes("screen-block"));
  assert.ok(feed(ORG.match(/[\s\S]{1,23}/g)!).includes("screen-block"));
  assert.ok(!feed(["> please explain: This session belongs to another account\n", "Exit Claude Code is a button\n"]).includes("screen-block"));
});
