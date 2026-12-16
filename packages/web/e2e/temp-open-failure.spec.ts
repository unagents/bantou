import { expect, test } from "./fixtures";
import { CONV } from "./conversation-session.shared";
import { tempOpenFailureTests } from "./temp-open-failure.shared";

const go = async (page: import("@playwright/test").Page) => {
  await page.goto(`/s/${encodeURIComponent(CONV)}`);
  await expect(page.getByTestId("conversation-session")).toBeVisible();
};
for (const [label, w, h, touch] of [["phone 390", 390, 844, false], ["iPad 1180 touch", 1180, 820, true], ["PC 1440", 1440, 900, false]] as const) {
  test.describe(`temp open failure (${label})`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: touch });
    tempOpenFailureTests(test, go);
  });
}
