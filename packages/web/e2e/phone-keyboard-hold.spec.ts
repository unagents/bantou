import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The on-screen keyboard (visualViewport made shorter at the same width) must not resize the pty: another viewer of the
// session (the desktop) would be squeezed every time. The chat's visible part shrinks and shows the terminal's last line.
test.use({ viewport: { width: 390, height: 844 } });

async function setVv(page: Page, height: number | null, width: number | null = null) {
  await page.evaluate(
    ([h, w]) => {
      const vv = window.visualViewport as unknown as Record<string, unknown>;
      if (h === null) delete vv.height;
      else Object.defineProperty(vv, "height", { configurable: true, get: () => h });
      if (w === null) delete vv.width;
      else Object.defineProperty(vv, "width", { configurable: true, get: () => w });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    },
    [height, width] as const,
  );
}

async function lastLineInSight(page: Page, text: string) {
  const row = page.locator('[data-testid="terminal"] .xterm-rows > div', { hasText: text }).last();
  const r = (await row.boundingBox())!;
  const pane = (await page.getByTestId("terminal").boundingBox())!;
  return r.y >= pane.y - 1 && r.y + r.height <= pane.y + pane.height + 1;
}

for (const steps of [[500], [700, 600, 500]]) {
  test(`phone: the keyboard sends no terminal resize (${steps.join(" → ")})`, async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.locator(".xterm").first()).toBeVisible();
    const sent = () => stack.resizes.filter((r) => r.session === "alpha").length;
    await expect.poll(sent).toBeGreaterThan(0);
    const lines = Array.from({ length: 80 }, (_, i) => `row-${String(i).padStart(2, "0")}`).join("\r\n");
    stack.pushOutput("alpha", lines);
    await expect(page.getByTestId("terminal")).toContainText("row-79");
    await page.waitForTimeout(400);
    const before = sent();
    const rowsBefore = await page.locator('[data-testid="terminal"] .xterm-rows > div').count();

    for (const h of steps) {
      await setVv(page, h);
      await page.waitForTimeout(60);
    }
    const pageBox = page.getByTestId("phone-session-page");
    await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(500);
    await page.waitForTimeout(400);
    expect(sent()).toBe(before);
    expect(await page.locator('[data-testid="terminal"] .xterm-rows > div').count()).toBe(rowsBefore);
    await expect.poll(() => lastLineInSight(page, "row-79")).toBe(true);
    // new output while the keyboard is in stays in sight too
    stack.pushOutput("alpha", "\r\nrow-80");
    await expect(page.getByTestId("terminal")).toContainText("row-80");
    await expect.poll(() => lastLineInSight(page, "row-80")).toBe(true);

    await setVv(page, null);
    await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(844);
    await page.waitForTimeout(400);
    expect(sent()).toBe(before);
    expect(await page.getByTestId("terminal").evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test("phone: a width change (rotation) still fits and sends the size", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  const sent = () => stack.resizes.filter((r) => r.session === "alpha").length;
  await expect.poll(sent).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const before = sent();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(sent).toBeGreaterThan(before);
});
