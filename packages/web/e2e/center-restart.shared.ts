// The center restarts while a screen stays open: the cut subscription ends at the browser (the web backend closes its answer),
// the browser reconnects, and the screen catches up on its own, with no reload. A restarted center has a new epoch and new
// sequence numbers (it rebuilds the conversations), so the screen reads the conversation again; nothing shows twice,
// the draft (text and photo) stays.
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

export function centerRestartTests(vp: { width: number; height: number }) {
  test.describe(`center restart ${vp.width}px`, () => {
    test.use({ viewport: vp });

    test("the open screen catches up after the center starts again with new numbers", async ({ page, stack }) => {
      test.setTimeout(90_000);
      putConversationSession(stack);
      await page.addInitScript(() => {
        HTMLInputElement.prototype.click = function () {};
      });
      await page.route("**/api/sessions/*/attachments", (r) => r.fulfill({ json: { saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "p.png" }] } }));
      await page.goto(`/s/${CONV}`);
      const conv = page.getByTestId("conversation-session");
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
      await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
      const input = conv.getByTestId("composer-input");
      await input.fill("書きかけ");
      await conv.getByTestId("composer-attach").click();
      await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await expect(conv.getByTestId("composer-attachment")).toHaveCount(1);

      stack.centerDown();
      await expect.poll(() => stack.conversationStreams(CONV)).toBe(0);
      // the center is rebuilt: other numbers (the first two events are one event now), a new epoch
      const at = Date.now();
      stack.conversations[CONV] = [
        { kind: "user_message", seq: 11, at, data: { text: "最初の発言", from: { kind: "desktop" }, queued: false } },
        { kind: "assistant_block", seq: 12, at, data: { messageId: "m1", index: 0, block: "text", text: "最初の応答" } },
        { kind: "assistant_block", seq: 13, at, data: { messageId: "m9", index: 0, block: "text", text: "止まっている間の発言" } },
      ];
      stack.center.tools.set("session_list", [
        { name: CONV, state: "connected", view: "conversation" },
        { name: "alpha", state: "connected" },
        { name: "newcomer", state: "connected" },
      ]);
      await page.waitForTimeout(1500);
      stack.centerUp("e2e-epoch-2");

      // within 30 s, with no reload
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "止まっている間の発言" })).toBeVisible({ timeout: 30_000 });
      // the session list (PC width: the side list is on the screen; the phone's list is its own page)
      if (vp.width >= 1000) await expect(page.locator('[data-testid="side-row"][data-name="newcomer"]')).toHaveCount(1, { timeout: 30_000 });
      stack.conversationPush(CONV, { kind: "assistant_block", messageId: "m10", index: 0, block: "text", text: "起き直した後の発言" });
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "起き直した後の発言" })).toBeVisible({ timeout: 30_000 });
      // not twice
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toHaveCount(1);
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "止まっている間の発言" })).toHaveCount(1);
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "起き直した後の発言" })).toHaveCount(1);
      // the draft stays
      await expect(input).toHaveValue("書きかけ");
      await expect(conv.getByTestId("composer-attachment")).toHaveCount(1);
    });
  });
}
