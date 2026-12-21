// #92 on the phone (390x844): loading / error + retry / empty / a cut subscription, on the session page.
import { expect, test } from "./fixtures";
import { conversationLoadingTests } from "./conversation-loading.shared";

test.use({ viewport: { width: 390, height: 844 } });

test.describe("phone: conversation history loading (#92)", () => {
  conversationLoadingTests(async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("phone-session-page")).toBeVisible();
  });
});
