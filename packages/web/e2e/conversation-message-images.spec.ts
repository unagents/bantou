// A message sent with images shows them in its bubble: (a) sent while idle, (b) sent while claude is running (queued), (c) after the page is reopened.
// Two images sit side by side without overflowing at 390 and 320 widths; a tap opens a larger view; a missing file shows its name with the 画像 mark.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
const SIZES = [
  { name: "phone390", width: 390, height: 844 },
  { name: "phone320", width: 320, height: 640 },
  { name: "pc", width: 1440, height: 900 },
];

async function serveImages(page: Page) {
  await page.route(`**/api/sessions/${CONV}/attachments/*`, (route) => {
    if (route.request().url().includes("gone.png")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: "image/png", headers: { "x-content-type-options": "nosniff" }, body: PNG });
  });
}
const ATT = [{ id: "20261215-010101-01.png", name: "image", mimeType: "image/png" }, { id: "20261215-010101-02.png", name: "image", mimeType: "image/png" }];

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("images show in the bubble when idle, when queued, and after reopening", async ({ page, stack }) => {
      putConversationSession(stack);
      await serveImages(page);
      await page.goto(`/s/${CONV}`);
      const conv = page.getByTestId("conversation-session");
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();

      // (a) idle
      stack.conversationPush(CONV, { kind: "user_message", text: "待機中に送った", attachments: ATT, from: { kind: "web", id: "w" }, queued: false });
      const a = conv.getByTestId("message-user").filter({ hasText: "待機中に送った" });
      await expect(a.getByTestId("message-user-image")).toHaveCount(2);
      await expect.poll(() => a.locator("img").first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);

      // (b) queued while running, one image gone
      stack.conversationPush(CONV, { kind: "user_message", text: "動作中に送った", attachments: [ATT[0]!, { id: "gone.png", name: "gone.png", mimeType: "image/png" }], from: { kind: "web", id: "w" }, queued: true });
      const b = conv.getByTestId("message-user").filter({ hasText: "動作中に送った" });
      await expect(b.getByTestId("message-user-queued")).toBeVisible();
      await expect(b.getByTestId("message-user-image")).toHaveCount(1);
      await expect(b.getByTestId("message-user-image-missing")).toContainText("画像");
      await expect(b.getByTestId("message-user-image-missing")).toContainText("gone.png");

      // fits, and a tap opens the larger view
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await a.getByTestId("message-user-image").first().click();
      await expect(page.getByTestId("message-user-image-big")).toBeVisible();
      await page.getByTestId("message-user-image-big").click();
      await expect(page.getByTestId("message-user-image-big")).toHaveCount(0);

      // (c) reopened: the stored events come back with their images
      await page.reload();
      const a2 = page.getByTestId("conversation-session").getByTestId("message-user").filter({ hasText: "待機中に送った" });
      await expect(a2.getByTestId("message-user-image")).toHaveCount(2);
      const b2 = page.getByTestId("conversation-session").getByTestId("message-user").filter({ hasText: "動作中に送った" });
      await expect(b2.getByTestId("message-user-image-missing")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}
