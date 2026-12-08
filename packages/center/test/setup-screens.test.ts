import assert from "node:assert/strict";
import { test } from "node:test";
import { SETUP_SCREENS } from "../src/agents/claude/setup-screens.js";
import { createClaudeScreen, endsWithSetupScreen, matchesSetupScreen } from "../src/agents/claude/screen.js";

const strip = (t: string): string => t.replace(/\s+/g, "");
const hit = (t: string): boolean => SETUP_SCREENS.some((s) => (s.settleMs ? endsWithSetupScreen(strip(t), s) : matchesSetupScreen(strip(t), s)));

const ACCOUNT = "  This session belongs to another account\n\n  Started as    another account\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n";
const ORG = "  This session belongs to another organization\n\n  Started as    another organization\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n    Continue, and don't ask again for acme\n\n  Enter to confirm · Esc to exit\n";

test("続きの会話の持ち主の確認: 実物の画面（account は選択肢 3 つ・organization は 4 つ）に当たる。字抜けも許す", () => {
  assert.equal(hit(ACCOUNT), true);
  assert.equal(hit(ORG), true);
  assert.equal(hit(ACCOUNT.replace("belongs to another", "belongs to anot er").replace("Exit Claude Code", "Exit Claue Cde").replace("Enter to confirm", "Enter to cnfim")), true);
});

test("続きの会話の持ち主の確認: 本文に題の文が在るだけでは当てない（選択肢の文・末尾の案内が題の後に続く時だけ）", () => {
  assert.equal(hit("The text 'This session belongs to another account' is shown when you resume."), false);
  assert.equal(hit("This session belongs to another account\n❯ Exit Claude Code\n"), false);
  assert.equal(hit("This session belongs to another account\n Started as x\n❯ Exit Claude Code\n"), false);
  assert.equal(hit("Enter to confirm\nExit Claude Code\nThis session belongs to another account\n"), false);
});

test("画面は分割して届いても当たる。本文だけの画面では screen-block を出さない", () => {
  const feed = (chunks: string[]) => {
    const r = createClaudeScreen({ autoConsent: false });
    const out: string[] = [];
    chunks.forEach((c, i) => out.push(...r.feed({ text: c } as never, i).map((e) => e.type)));
    out.push(...(r.poll?.(chunks.length + 1000) ?? []).map((e) => e.type));
    return out;
  };
  assert.ok(feed(ACCOUNT.match(/[\s\S]{1,17}/g)!).includes("screen-block"));
  assert.ok(feed(ORG.match(/[\s\S]{1,23}/g)!).includes("screen-block"));
  assert.ok(!feed(["> please explain: This session belongs to another account\n", "Exit Claude Code is a button\n"]).includes("screen-block"));
});

/** 読み手に chunk を順に渡し（各 chunk の時刻つき）、最後に poll した結果の event 名を返す。 */
const run = (chunks: [string, number][], pollAt: number): string[] => {
  const r = createClaudeScreen({ autoConsent: false });
  const out: string[] = [];
  for (const [c, t] of chunks) out.push(...r.feed({ text: c } as never, t).map((e) => e.type));
  out.push(...(r.poll?.(pollAt) ?? []).map((e) => e.type));
  return out;
};
const QUOTE = "> " + ACCOUNT.replace(/\n/g, "\n> ") + "\n\n────────\n> \n────────\n  ? for shortcuts   context 3%\n";

test("確認の画面: 確定は 300 ms 後。それまでは出さない（feed でも 299 ms の poll でも出ない）", () => {
  assert.deepEqual(run([[ACCOUNT, 1000]], 1299), []);
  assert.deepEqual(run([[ACCOUNT, 1000]], 1300), ["screen-block"]);
  assert.deepEqual(run([[ORG, 1000]], 1300), ["screen-block"]);
});

test("確認の画面: 会話の引用（描き直しの後に入力欄と status の行が続く）では確定しない", () => {
  assert.deepEqual(run([[QUOTE, 0]], 5000), []);
  // 画面と同じ文字が先に届いて、その後に入力欄が続く（待ちの間に続きが来たら判定し直す）
  assert.deepEqual(run([[ACCOUNT, 0], ["────────\n> \n────────\n  ? for shortcuts   context 3%\n", 100]], 5000), []);
});

test("確認の画面: 分割して届いても、続きの無いまま 300 ms で確定する。続きの文字が来れば待ち直す", () => {
  const parts = ACCOUNT.match(/[\s\S]{1,13}/g)!.map((c, i) => [c, i * 10] as [string, number]);
  const last = parts[parts.length - 1][1];
  assert.deepEqual(run(parts, last + 299), []);
  assert.deepEqual(run(parts, last + 300), ["screen-block"]);
});

test("確認の画面: 点滅・cursor の列だけの出力は続きに数えない（待ちは延びない）。字抜けは許す", () => {
  assert.deepEqual(run([[ACCOUNT, 0], ["  ", 100], ["\n", 200], ["▌", 250]], 300), ["screen-block"]);
  const drop = ACCOUNT.replace("Started as", "Statd as").replace("Exit Claude Code", "Exit Claue Cde");
  assert.deepEqual(run([[drop, 0]], 300), ["screen-block"]);
});

test("確認の画面: 確定の前に準備完了が来れば出さない", () => {
  const r = createClaudeScreen({ autoConsent: false });
  r.feed({ text: ACCOUNT } as never, 0);
  const ev = r.feed({ text: "Remote Control active https://claude.ai/code/session_abc123\n" } as never, 100).map((e) => e.type);
  assert.ok(ev.includes("ready"));
  assert.deepEqual(r.poll?.(1000), []);
});

test("フォルダの確認は今まで通り、feed の中ですぐ当たる", () => {
  const r = createClaudeScreen({ autoConsent: false });
  assert.ok(r.feed({ text: "Accessing workspace:\n❯ 1. Yes, I trust this folder\n  2. No, exit\n" } as never, 0).some((e) => e.type === "screen-block"));
});
