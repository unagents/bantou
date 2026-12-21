// #92: while the latest page of a conversation is being read the view says so; a failure shows an error with a retry;
// a read that succeeds with nothing shows the empty notice; a cut subscription keeps the history that is already held.
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";
import type { Stack } from "./stack";

/** Back to a center that answers the latest page at once (the stack lives for the worker). */
function clearPageMode(stack: Stack) {
  for (const k of Object.keys(stack.conversationPageMode)) {
    delete stack.conversationPageMode[k];
    stack.conversationPageRelease(k);
  }
}

export function conversationLoadingTests(open: (page: Page, name: string) => Promise<void>) {
  test.afterEach(({ stack }) => {
    clearPageMode(stack);
    // the stack lives for the worker: the center is up again with the epoch it started with
    stack.centerUp("e2e-epoch");
  });

  test("#92 the latest page is awaited: loading is shown, then the history", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.conversationPageMode[CONV] = "hold";
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("conversation-loading")).toBeVisible();
    await expect(conv.getByTestId("conversation-loading")).toHaveText("履歴を読み込み中…");
    await expect(conv.getByTestId("conversation-empty")).toHaveCount(0);
    await expect(conv.getByTestId("message-assistant")).toHaveCount(0);
    // the composer is usable while the history is read
    await expect(conv.getByTestId("composer")).toBeVisible();

    delete stack.conversationPageMode[CONV];
    expect(stack.conversationPageRelease(CONV)).toBeGreaterThan(0);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
  });

  test("#92 a failed read shows an error and a retry; the retry reads the history", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.conversationPageMode[CONV] = "fail";
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const error = conv.getByTestId("conversation-load-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("履歴を読み込めませんでした");
    await expect(conv.getByTestId("conversation-loading")).toHaveCount(0);
    await expect(conv.getByTestId("conversation-empty")).toHaveCount(0);
    expect(stack.conversationStreams(CONV)).toBe(0);

    // still failing: the retry comes back to the error
    const before = stack.conversationPageCalls(CONV);
    await conv.getByTestId("conversation-retry").click();
    await expect.poll(() => stack.conversationPageCalls(CONV)).toBe(before + 1);
    await expect(error).toBeVisible();

    delete stack.conversationPageMode[CONV];
    await conv.getByTestId("conversation-retry").click();
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
    expect(stack.conversationPageCalls(CONV)).toBe(before + 2);
  });

  test("#92 a read that succeeds with no message shows the empty notice, not loading or an error", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.conversations[CONV] = [];
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("conversation-empty")).toBeVisible();
    await expect(conv.getByTestId("conversation-loading")).toHaveCount(0);
    await expect(conv.getByTestId("conversation-load-error")).toHaveCount(0);
    // the first message replaces the notice
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
    stack.conversationPush(CONV, { kind: "assistant_block", messageId: "m1", index: 0, block: "text", text: "最初の一言" });
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の一言" })).toBeVisible();
    await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
  });

  test("#92 a cut subscription keeps the held history on the screen", async ({ page, stack }) => {
    test.setTimeout(90_000);
    putConversationSession(stack);
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const first = conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" });
    await expect(first).toBeVisible();
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
    const calls = stack.conversationPageCalls(CONV);

    stack.centerDown();
    try {
      await expect(conv.getByTestId("conversation-connection")).toBeVisible({ timeout: 30_000 });
      // the history stays; it is not replaced by loading / an error / the empty notice
      await expect(first).toBeVisible();
      await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
      expect(stack.conversationPageCalls(CONV)).toBe(calls);
    } finally {
      stack.centerUp("e2e-epoch-92");
    }
    await expect(conv.getByTestId("conversation-connection")).toHaveCount(0, { timeout: 30_000 });
    await expect(first).toHaveCount(1, { timeout: 30_000 });
    await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
  });
}
