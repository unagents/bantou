import { expect, test } from "./fixtures";
import { tempChatTests } from "./temp-chat.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe("temp chat (PC 1440)", () => {
  tempChatTests(test, async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("conversation-session")).toBeVisible();
  });
});
