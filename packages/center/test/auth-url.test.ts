import { test } from "node:test";
import assert from "node:assert/strict";
import { findAuthUrl, isAuthHost, isAuthUrl } from "../src/agents/claude/auth-url.js";
import { findLoginUrl } from "../src/agents/claude/screen.js";

const SHORT = `https://claude.ai/oauth/authorize?${"a".repeat(43)}`;
const LONG = "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz";
const PASTE = "Paste code here if prompted > ";

test("findAuthUrl: 短い形（claude.ai/oauth/authorize?<値>）を拾う", () => {
  const text = `If the browser didn't open, visit:\n\n${SHORT}\n\n${PASTE}`;
  assert.equal(findAuthUrl(text), SHORT);
  assert.equal(findLoginUrl(text), SHORT);
});

test("findAuthUrl: 長い形も拾う", () => {
  assert.equal(findAuthUrl(`visit:\n${LONG}\n\n`), LONG);
});

test("findAuthUrl: URL の直後が単独の改行 + Paste… でも Paste をつなげない", () => {
  assert.equal(findAuthUrl(`visit:\n${SHORT}\n${PASTE}`), SHORT);
  assert.equal(findAuthUrl(`visit:\n${SHORT}\nPaste code here`), SHORT);
  // 同じ行に続いた形も切る
  assert.equal(findAuthUrl(`visit:\n${SHORT}${PASTE}`), SHORT);
});

test("findAuthUrl: 空行 + Paste… でも切れる", () => {
  assert.equal(findAuthUrl(`visit:\n\n${SHORT}\n\n${PASTE}`), SHORT);
});

test("findAuthUrl: 幅で折り返した短い形（値の途中で改行）をつなぐ", () => {
  assert.equal(findAuthUrl(`visit:\n\n${SHORT.slice(0, 30)}\n${SHORT.slice(30)}\n\n${PASTE}`), SHORT);
  assert.equal(findAuthUrl(`visit:\n\n${SHORT.slice(0, 40)}\n${SHORT.slice(40)}\n${PASTE}`), SHORT);
});

test("findAuthUrl: 幅で折り返した長い形をつなぐ", () => {
  const parts = [LONG.slice(0, 35), LONG.slice(35, 70), LONG.slice(70)];
  assert.equal(findAuthUrl(`visit:\n${parts.join("\n")}\n\n${PASTE}`), LONG);
  assert.equal(findAuthUrl(`visit:\n${parts.join("\n")}\n${PASTE}`), LONG);
});

test("findAuthUrl: sub domain と anthropic.com を拾う", () => {
  const u = "https://console.anthropic.com/oauth/authorize?x=1";
  assert.equal(findAuthUrl(`${u}\n\n`), u);
});

test("findAuthUrl: domain の外の URL は拾わない", () => {
  assert.equal(findAuthUrl("visit:\n\nhttps://evil.example/oauth/authorize?x=1\n\n"), undefined);
  assert.equal(findAuthUrl("https://claude.ai.evil.example/oauth/authorize?x=1\n\n"), undefined);
  assert.equal(findAuthUrl("https://evilclaude.ai/oauth/authorize?x=1\n\n"), undefined);
  assert.equal(isAuthHost("http://claude.ai/oauth"), false);
});

test("findAuthUrl: 認証の頁の形でない URL は拾わない（visit: の次の行も同じ）", () => {
  for (const u of [
    "https://claude.ai/chat/oauth-help",
    "https://claude.ai/redirect?to=/oauth/authorize",
    "https://claude.ai@evil.example/oauth/authorize",
    "https://claude.ai:8443/oauth/authorize",
    "http://claude.ai/oauth/authorize",
    "https://claude.ai/login/abc",
    "https://claude.ai/oauth/authorizex",
    "https://claude.ai/x/oauth/authorize",
  ]) {
    assert.equal(findAuthUrl(`${u}\n\n`), undefined, u);
    assert.equal(findAuthUrl(`If the browser didn't open, visit:\n\n${u}\n\n`), undefined, u);
    assert.equal(isAuthUrl(u), false, u);
  }
  assert.equal(isAuthUrl(SHORT), true);
  assert.equal(isAuthUrl(LONG), true);
});

test("findAuthUrl: チャンクの末尾で切れた途中の URL は採らない", () => {
  assert.equal(findAuthUrl(`visit:\n\n${SHORT}`), undefined);
  assert.equal(findAuthUrl(`visit:\n\n${SHORT}\nPas`), undefined);
});
