// UI7 at PC width (1440x900): the shared MainBoard opens a `view: conversation` session as the conversation view.
import { expect, test } from "./fixtures";
import { CONV, conversationTests, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 1440, height: 900 } });

test.describe("PC width: conversation session (UI7)", () => {
  conversationTests(async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("pane-row")).toBeVisible();
  });
});

// UI8: an older center (no `protocolFeatures`) gets one notice under the header; the page still fits the window (no vertical scroll).
test("an older center's notice does not push the page past the window", async ({ page, stack }) => {
  stack.setProtocolFeaturesUnsupported(true);
  try {
    putConversationSession(stack);
    await page.goto(`/s/${encodeURIComponent(CONV)}`);
    await expect(page.getByTestId("center-old-notice")).toBeVisible();
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("composer")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
    // the composer's bottom is inside the window
    const box = await conv.getByTestId("composer").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
  } finally {
    stack.setProtocolFeaturesUnsupported(false);
  }
});

test("a center with conversation-v1 shows no notice", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.goto(`/s/${encodeURIComponent(CONV)}`);
  await expect(page.getByTestId("conversation-session").getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("center-old-notice")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
});
