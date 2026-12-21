// #92 at PC width (1440x900): loading / error + retry / empty / a cut subscription, and switching between sessions
// (the side list picks a session with no reload, so the store's held history is what comes back).
import { expect, test } from "./fixtures";
import { conversationLoadingTests } from "./conversation-loading.shared";
import { CONV, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 1440, height: 900 } });

const OTHER = "talk2";

test.describe("PC width: conversation history loading (#92)", () => {
  conversationLoadingTests(async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("pane-row")).toBeVisible();
  });

  test("#92 another session's slow read does not show the previous history; the held history comes back with no new read", async ({ page, stack }) => {
    putConversationSession(stack);
    const at = Date.now();
    stack.conversations[OTHER] = [{ kind: "assistant_block", seq: 1, at, data: { messageId: "o1", index: 0, block: "text", text: "別の会話の応答" } }];
    stack.center.tools.set("session_list", [
      { name: CONV, state: "connected", view: "conversation" },
      { name: OTHER, state: "connected", view: "conversation" },
    ]);
    try {
      await page.goto(`/s/${encodeURIComponent(CONV)}`);
      const conv = page.getByTestId("conversation-session");
      const first = conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" });
      await expect(first).toBeVisible();
      const calls = stack.conversationPageCalls(CONV);

      // to the other session while its latest page does not answer
      stack.conversationPageMode[OTHER] = "hold";
      await page.locator(`[data-testid="side-row"][data-name="${OTHER}"]`).click();
      await expect(conv.getByTestId("conversation-loading")).toBeVisible();
      await expect(first).toHaveCount(0);

      // back before it answers: the held history is there, with no loading and no new read
      await page.locator(`[data-testid="side-row"][data-name="${CONV}"]`).click();
      await expect(first).toBeVisible();
      await expect(conv.getByTestId("conversation-placeholder")).toHaveCount(0);
      expect(stack.conversationPageCalls(CONV)).toBe(calls);

      // the late answer of the other session does not change this one
      delete stack.conversationPageMode[OTHER];
      stack.conversationPageRelease(OTHER);
      await page.waitForTimeout(500);
      await expect(first).toHaveCount(1);
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "別の会話の応答" })).toHaveCount(0);

      // and the other session shows its own history when picked
      await page.locator(`[data-testid="side-row"][data-name="${OTHER}"]`).click();
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "別の会話の応答" })).toBeVisible();
      await expect(first).toHaveCount(0);
    } finally {
      delete stack.conversationPageMode[OTHER];
      stack.conversationPageRelease(OTHER);
      delete stack.conversations[OTHER];
    }
  });
});
