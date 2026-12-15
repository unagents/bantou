// N1: the newline button is phone-width only.
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test("PC width: no newline button", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(page.getByTestId("composer-newline")).toBeHidden();
});
