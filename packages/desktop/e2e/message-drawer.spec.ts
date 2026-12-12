import type { Page } from "@playwright/test";

import { expect, pickSession, sessionMain, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

// The main screen is two columns (session list | terminal). The session's changes open from the bar's "Changes" button in a dialog.
const dialog = (page: Page) => page.getByRole("dialog");
const openChanges = (page: Page) => page.getByTestId("session-changes-open");
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOT_DIR}/${name}.png` });

const longName = "upgrade-mini10-broker-with-a-very-long-change-name-that-must-stay-readable";

test.describe("two columns, changes in a dialog from the session bar", () => {
  test.use({
    seed: {
      ...boardSeed,
      sessionChanges: {
        "stroke-board": { names: [longName] },
        careery: { names: ["careery-change"] },
        "agent-messenger": { names: [] },
      },
    },
  });

  test("the main screen has the list and the terminal only; no changes column", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await expect(sessionMain(page, "stroke-board")).toBeVisible();
    await expect(page.getByTestId("changes-panel")).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Changes" })).toHaveCount(0);

    const row = (await page.getByTestId("pane-row").boundingBox())!;
    const side = (await page.getByRole("navigation", { name: "セッション一覧" }).boundingBox())!;
    const term = (await page.getByTestId("right-col").boundingBox())!;
    expect(Math.abs(side.x - row.x)).toBeLessThanOrEqual(1);
    expect(term.x).toBeGreaterThan(side.x + side.width - 1);
    expect(Math.abs(term.x + term.width - (row.x + row.width))).toBeLessThanOrEqual(1);
    await shot(page, "two-columns-1280");
  });

  test("the bar's Changes button opens the session's changes in a dialog, and the dialog closes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await expect(page.getByTestId("session-bar").getByTestId("session-changes-open")).toBeVisible();
    await openChanges(page).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText("stroke-board の Changes");
    await expect(dialog(page).getByTestId("changes-item")).toHaveText(longName);
    await shot(page, "changes-dialog-1280");

    // the close button closes it
    await dialog(page).getByRole("button", { name: /close|閉じる/i }).click();
    await expect(dialog(page)).toHaveCount(0);

    // another session shows its own changes; Esc closes it
    await pickSession(page, "careery");
    await expect(sessionMain(page, "careery")).toBeVisible();
    await openChanges(page).click();
    await expect(dialog(page).getByTestId("changes-item")).toHaveText("careery-change");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });

  test("a session without changes says so in the dialog", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await pickSession(page, "agent-messenger");
    await openChanges(page).click();
    await expect(dialog(page).getByTestId("changes-empty")).toHaveText("Changes はありません");
    await expect(dialog(page).getByTestId("changes-item")).toHaveCount(0);
  });
});
