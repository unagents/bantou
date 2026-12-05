import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

const panel = (page: Page) => page.getByTestId("changes-panel");
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOT_DIR}/${name}.png` });

const longName = "upgrade-mini10-broker-with-a-very-long-change-name-that-must-stay-readable";

test.describe("changes panel at the old drawer position", () => {
  test.use({
    seed: {
      ...boardSeed,
      sessionChanges: {
        "stroke-board": { names: [longName] },
        careery: { names: ["careery-change"] },
      },
    },
  });

  test("the fixed panel sits at the right edge; selecting a session still shows its terminal", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await pickSession(page, "stroke-board");

    await expect(page.getByTestId("message-drawer")).toHaveCount(0);
    await expect(page.getByTestId("message-drawer-handle")).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole("heading", { name: "Changes" })).toBeVisible();
    await expect(panel(page)).toContainText("stroke-board");
    await expect(panel(page).getByTestId("changes-item")).toHaveText(longName);

    const box = (await panel(page).boundingBox())!;
    const row = (await page.getByTestId("pane-row").boundingBox())!;
    expect(Math.round(box.width)).toBe(240);
    expect(Math.abs(box.x + box.width - (row.x + row.width))).toBeLessThanOrEqual(1);
    const term = (await page.getByTestId("terminal-pane").boundingBox())!;
    expect(term.x + term.width).toBeLessThanOrEqual(box.x + 0.5);
    await expect(page.locator('section[aria-label="stroke-board"]')).toBeVisible();
    await shot(page, "changes-panel-1280");

    await pickSession(page, "careery");
    await expect(page.locator("[aria-current=true]")).toContainText("careery");
    await expect(page.locator('section[aria-label="careery"]')).toBeVisible();
    await expect(panel(page)).toContainText("careery");
    await expect(panel(page).getByTestId("changes-item")).toHaveText("careery-change");
  });

  test("a narrow window scrolls the pane row, not the document, and keeps the panel 240px", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 800 });
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await expect(panel(page)).toBeVisible();
    expect(Math.round((await panel(page).boundingBox())!.width)).toBe(240);

    const scroll = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="pane-row"]')!;
      const doc = document.documentElement;
      return { rowS: row.scrollWidth, rowC: row.clientWidth, docS: doc.scrollWidth, docC: doc.clientWidth };
    });
    expect(scroll.rowS, "pane row scrolls sideways").toBeGreaterThan(scroll.rowC);
    expect(scroll.docS, "document does not scroll").toBeLessThanOrEqual(scroll.docC);

    await page.getByTestId("pane-row").evaluate((row) => {
      row.scrollLeft = row.scrollWidth;
    });
    const box = (await panel(page).boundingBox())!;
    const row = (await page.getByTestId("pane-row").boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 1);
    const term = (await page.getByTestId("terminal-pane").boundingBox())!;
    expect(term.x + term.width).toBeLessThanOrEqual(box.x + 0.5);
    await shot(page, "changes-panel-narrow");
  });
});
