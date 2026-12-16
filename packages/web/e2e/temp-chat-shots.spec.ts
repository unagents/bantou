import { devices } from "@playwright/test";
import { expect, test } from "./fixtures";
import { tempShotsTests } from "./temp-chat-shots.shared";

const go = async (page: import("@playwright/test").Page, name: string) => {
  await page.goto(`/s/${encodeURIComponent(name)}`);
  await expect(page.getByTestId("conversation-session")).toBeVisible();
};
for (const [w, h] of [[390, 844], [320, 640]] as const) {
  test.describe(`temp shots phone ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h } });
    tempShotsTests(test, `phone${w}`, true, go);
  });
}
test.describe("temp shots iPad landscape touch", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, userAgent: devices["iPad (gen 7) landscape"].userAgent });
  tempShotsTests(test, "ipad", true, go);
});
