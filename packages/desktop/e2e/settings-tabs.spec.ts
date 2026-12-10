import { expect, test } from "./fixtures";

test.describe("header: 接続 and center open their own views", () => {
  test("接続 opens the connect view (no center tabs)", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toBeVisible();
    await expect(dlg).not.toHaveAttribute("data-view", "center");
    await expect(dlg.getByTestId("center-enabled")).toBeVisible();
    await expect(dlg.getByTestId("center-tabs")).toHaveCount(0);
  });

  test("center opens the center view; the 4 tabs switch the panels", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    // the testid on the UTabs items is not rendered on the triggers (see report): find them by role and label
    const tab = (name: string) => dlg.getByRole("tab", { name, exact: true });
    for (const t of ["状態", "この PC の center", "共通の設定", "OpenSpec"]) await expect(tab(t)).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
    await tab("この PC の center").click();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeHidden();
    await tab("共通の設定").click();
    await expect(dlg.getByTestId("center-common-section")).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeHidden();
    await tab("OpenSpec").click();
    await expect(dlg.getByTestId("center-openspec-section")).toBeVisible();
    await expect(dlg.getByTestId("center-common-section")).toBeHidden();
  });

  test("center を更新 opens the center view on the status tab", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-center-update").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
  });
});
