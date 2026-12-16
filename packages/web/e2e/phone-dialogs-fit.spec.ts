import { test, expect, openPhoneActions } from "./fixtures";
import type { Page } from "@playwright/test";

// At phone width each dialog stays inside the screen (no part of it off to a side, no sideways scroll).
async function expectFits(page: Page) {
  const dialog = page.getByRole("dialog").last();
  await expect(dialog).toBeVisible();
  const vw = page.viewportSize()!.width;
  await expect.poll(async () => {
    const b = (await dialog.boundingBox())!;
    return b.x >= 0 && b.x + b.width <= vw + 0.5;
  }).toBe(true);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test.describe("phone: dialogs fit the screen", () => {
  test("list page: approvals, center", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/");
    for (const id of ["open-approvals", "open-center"]) {
      await page.getByTestId(id).click();
      await expectFits(page);
    }
  });

  test("terminal page: session settings, remote", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.getByTestId("conversation-session")).toBeVisible();
    for (const id of ["session-settings-open", "session-remote-open"]) {
      await openPhoneActions(page);
      await page.getByTestId(id).first().click();
      await expectFits(page);
    }
  });
});
