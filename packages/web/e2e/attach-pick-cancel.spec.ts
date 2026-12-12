import { test, expect } from "./fixtures";

// A browser that sends no "cancel" when the file picker is closed: the window getting its focus back with no "change"
// after it counts as a cancel. The hidden input leaves the DOM and the "sending" note does not stay.
test("a file pick closed without a cancel event is taken as cancelled", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  // Stand in for a picker that opens and closes without a change or cancel event.
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
  await expect(page.getByTestId("terminal-sending")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("attach-file-input")).toHaveCount(0);
  await expect(page.getByTestId("terminal-sending")).toHaveCount(0);
});
