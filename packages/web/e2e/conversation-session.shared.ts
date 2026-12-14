// UI7: a `view: conversation` session opens as the conversation view (status bar + conversation + composer) on the web,
// at PC width and on the phone, as on the desktop (UI6); a terminal session stays a terminal. The fake center (stack.ts)
// answers conversationPage / pendingAsks / sendMessage / answerAsk and feeds the conversation subscription.
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Stack } from "./stack";

export const CONV = "talk";

/** A `view: conversation` session with one exchange already held by the center (and, with `ask`, a waiting permission ask), beside a terminal session. */
export function putConversationSession(stack: Stack, ask = false) {
  const at = Date.now();
  stack.conversations[CONV] = [
    { kind: "user_message", seq: 1, at, data: { text: "最初の発言", from: { kind: "desktop" }, queued: false } },
    { kind: "assistant_block", seq: 2, at, data: { messageId: "m1", index: 0, block: "text", text: "最初の応答" } },
  ];
  delete stack.conversationPendingAsks[CONV];
  if (ask) {
    const body = { askId: "ask-1", type: "permission", toolName: "Bash", input: { command: "ls" } };
    stack.conversations[CONV].push({ kind: "ask", seq: 3, at, data: body });
    stack.conversationPendingAsks[CONV] = [{ ...body, at }];
  }
  stack.sendMessageRequests.length = 0;
  stack.answerAskRequests.length = 0;
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation" },
    { name: "alpha", state: "connected" },
  ]);
}

/** No horizontal scroll on the page (nothing wider than the window). */
export const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** The tests, with `open` showing a session (PC: the URL picks it on the main screen; phone: its own page). */
export function conversationTests(open: (page: Page, name: string) => Promise<void>) {
  test("a conversation session opens as the conversation view; a sent message and the streamed reply are drawn", async ({ page, stack }) => {
    putConversationSession(stack);
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv).toBeVisible();
    await expect(conv.getByTestId("status-bar")).toBeVisible();
    await expect(conv.getByTestId("composer")).toBeVisible();
    await expect(page.locator(".xterm")).toHaveCount(0);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
    // nothing is sent to a pty for a conversation session
    expect(stack.resizes.filter((r) => r.session === CONV)).toEqual([]);

    await conv.getByTestId("composer-input").fill("こんにちは");
    await conv.getByTestId("composer-send").click();
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "こんにちは" }]);
    await expect(conv.getByText("こんにちは")).toBeVisible();
    stack.conversationPush(CONV, { kind: "assistant_block", messageId: "m2", index: 0, block: "text", text: "応答が届いた" });
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "応答が届いた" })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    expect(stack.resizes.filter((r) => r.session === CONV)).toEqual([]);
  });

  test("answering a permission ask sends answerAsk", async ({ page, stack }) => {
    putConversationSession(stack, true);
    await open(page, CONV);
    const ask = page.getByTestId("conversation-session").getByTestId("ask-permission");
    await expect(ask).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await ask.getByTestId("ask-allow").click();
    await expect
      .poll(() => stack.answerAskRequests.map((r) => ({ session: r.session, askId: r.askId, decision: (r.reply as { decision: string }).decision })))
      .toEqual([{ session: CONV, askId: "ask-1", decision: "allow" }]);
  });

  test("a terminal session still opens as the terminal", async ({ page, stack }) => {
    putConversationSession(stack);
    await open(page, "alpha");
    await expect(page.locator(".xterm").first()).toBeVisible();
    await expect(page.getByTestId("conversation-session")).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
  });
}
