import { describe, expect, test } from "bun:test";
import { findAuthUrl, isAuthHost } from "../src/agents/claude/auth-url.js";
import { findLoginUrl } from "../src/agents/claude/screen.js";

const SHORT = `https://claude.ai/oauth/authorize?${"a".repeat(43)}`;
const LONG = "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz";

describe("findAuthUrl", () => {
  test("短い形（claude.ai/oauth/authorize?<値>）を拾う", () => {
    const text = `If the browser didn't open, visit:\n\n${SHORT}\n\nPaste code here if prompted > `;
    expect(findAuthUrl(text)).toBe(SHORT);
    expect(findLoginUrl(text)).toBe(SHORT);
  });
  test("長い形も拾う", () => {
    expect(findAuthUrl(`visit:\n${LONG}\n\n`)).toBe(LONG);
  });
  test("折返しで分かれた短い形をつなぐ", () => {
    const text = `visit:\n\n${SHORT.slice(0, 30)}\n${SHORT.slice(30)}\n\nPaste code here if prompted > `;
    expect(findAuthUrl(text)).toBe(SHORT);
  });
  test("sub domain と anthropic.com を拾う", () => {
    const u = "https://console.anthropic.com/oauth/authorize?x=1";
    expect(findAuthUrl(`${u}\n\n`)).toBe(u);
  });
  test("domain の外の URL は拾わない", () => {
    expect(findAuthUrl("visit:\n\nhttps://evil.example/oauth/authorize?x=1\n\n")).toBeUndefined();
    expect(findAuthUrl("https://claude.ai.evil.example/oauth/authorize?x=1\n\n")).toBeUndefined();
    expect(findAuthUrl("https://evilclaude.ai/oauth/authorize?x=1\n\n")).toBeUndefined();
    expect(isAuthHost("http://claude.ai/oauth")).toBe(false);
  });
  test("oauth を含まない時は visit: の次の行を採る（host は検査）", () => {
    const u = "https://claude.ai/login/abc";
    expect(findAuthUrl(`If the browser didn't open, visit:\n\n${u}\n\n`)).toBe(u);
    expect(findAuthUrl(`visit:\n\nhttps://evil.example/login\n\n`)).toBeUndefined();
  });
  test("チャンクの末尾で切れた途中の URL は採らない", () => {
    expect(findAuthUrl(`visit:\n\n${SHORT}`)).toBeUndefined();
  });
});
