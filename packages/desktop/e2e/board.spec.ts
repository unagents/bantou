import { resolve } from "node:path";

import { expect, pickSession, sessionMain, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });


test("side menu lists the sessions; the right pane shows only the selected one", async ({ page }) => {
  await page.goto("/");
  const rows = page.getByTestId("side-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("agent-messenger");
  await expect(rows.nth(0).getByTestId("side-count")).toHaveCount(0);
  // Nothing selected yet: the first one is shown.
  await expect(sessionMain(page, "agent-messenger")).toBeVisible();
  await expect(page.getByTestId("session-main")).toHaveCount(1);
  await pickSession(page, "careery");
  await expect(page.getByTestId("session-main")).toHaveCount(1);
  await expect(sideRow(page, "careery").getByTestId("side-count")).toHaveCount(0);
  const careery = sessionMain(page, "careery");
  // The side menu is on the left, the selected session on the right.
  const side = await page.getByRole("navigation", { name: "セッション一覧" }).boundingBox();
  const main = await careery.boundingBox();
  expect(main!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 2);
  await page.screenshot({ path: resolve(SHOT_DIR, "board.png"), fullPage: true });
});

test("the selection is not kept across a reload (first session again)", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await page.reload();
  await expect(sessionMain(page, "agent-messenger")).toBeVisible();
  await expect(sessionMain(page, "careery")).toHaveCount(0);
});
