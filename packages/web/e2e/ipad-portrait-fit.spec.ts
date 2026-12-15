// Phone width and iPad portrait (820x1180): the header and the composer stay inside the visible part.
import { test, expect } from "./fixtures";
import { putConversationSession } from "./conversation-session.shared";
import { CONV, expectFits, resetVisual, setVisual } from "./viewport-fit.shared";

for (const { w, h } of [{ w: 820, h: 1180 }, { w: 390, h: 844 }]) {
  test.describe(`touch ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    test("header and composer fit: no keyboard, keyboard, closed", async ({ page, stack }) => {
      putConversationSession(stack);
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("composer-input").first()).toBeVisible();
      await expectFits(page, '[data-testid="phone-session-top"]', h);
      await setVisual(page, 500, 40);
      await expectFits(page, '[data-testid="phone-session-top"]', 500, 40);
      await resetVisual(page);
      await expectFits(page, '[data-testid="phone-session-top"]', h);
    });
  });
}
