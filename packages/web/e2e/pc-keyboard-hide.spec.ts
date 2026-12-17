// B-0109: a mouse PC (pointer: fine) keeps its header and band with a shortened visual viewport and the input focused.
import { test, expect } from "./fixtures";
import { putConversationSession, CONV } from "./conversation-session.shared";
import { setVisual } from "./viewport-fit.shared";

test.describe("PC (mouse) 1440x900 is unchanged", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("nothing hides", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await page.getByTestId("composer-input").first().focus();
    await setVisual(page, 500);
    await page.waitForTimeout(300);
    await expect(page.getByTestId("status-bar").first()).toBeVisible();
    expect(await page.getByTestId("kbd-collapse").first().getAttribute("data-hidden")).toBeNull();
  });
});
