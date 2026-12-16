import { expect, test } from "./fixtures";
import { tempShotsTests } from "./temp-chat-shots.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe("temp shots PC 1440", () => {
  tempShotsTests(test, "pc1440", false, async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("conversation-session")).toBeVisible();
  });
});
