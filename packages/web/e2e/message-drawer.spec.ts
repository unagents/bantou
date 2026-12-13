import { expect, test } from "./fixtures";

// Phone width: the last messages' drawer (and its strip) is not shown; the page takes the whole width.
test.describe("message drawer (phone)", () => {
  test("neither the drawer nor its strip is on the list or a session's page; nothing scrolls sideways", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/");
    await expect(page.getByTestId("side-row")).toHaveCount(2);
    await expect.poll(() => stack.center.gets).toBeGreaterThan(0);
    await stack.pushSessionMessage("beta", "beta の最後の応答", "2026-11-09T10:00:00.000Z");
    const vw = page.viewportSize()!.width;
    for (const path of ["/", "/s/beta"]) {
      if (path !== "/") await page.goto(path);
      await expect(page.getByTestId(path === "/" ? "side-row" : "terminal-page").first()).toBeVisible();
      await expect(page.getByTestId("message-drawer")).toHaveCount(0);
      await expect(page.getByTestId("message-drawer-handle")).toHaveCount(0);
      // the page reaches the screen's right edge
      const row = (await page.getByTestId(path === "/" ? "side-row" : "phone-session-top").first().boundingBox())!;
      expect(row.x + row.width).toBeGreaterThan(vw - 1);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
  });
});
