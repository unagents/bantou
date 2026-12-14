// UI7 at PC width (1440x900): the shared MainBoard opens a `view: conversation` session as the conversation view.
import { expect, test } from "./fixtures";
import { conversationTests } from "./conversation-session.shared";

test.use({ viewport: { width: 1440, height: 900 } });

test.describe("PC width: conversation session (UI7)", () => {
  conversationTests(async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("pane-row")).toBeVisible();
  });
});
