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

// the port field shows only while this PC's center is on: turn it on in 接続 and save first
async function enableCenter(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
}

test.describe("center view: unsaved marks and the save's error", () => {
  test("a changed tab shows 未保存 in its heading; saving clears it", async ({ page }) => {
    await enableCenter(page);
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    await dlg.getByRole("tab", { name: "この PC の center" }).click();
    await expect(dlg.getByTestId("center-tab-dirty-local")).toHaveCount(0);
    await dlg.getByTestId("center-port").fill("7920");
    await expect(dlg.getByTestId("center-tab-dirty-local")).toBeVisible();
    await expect(dlg.getByTestId("center-tab-dirty-local")).toHaveText("未保存");
    await expect(dlg.getByTestId("center-tab-dirty-common")).toHaveCount(0);
    await dlg.getByTestId("settings-save").click();
    // saving closes the dialog (the toast of the first save may still be up)
    await expect(dlg).toBeHidden();
    await page.getByTestId("open-center").click();
    await expect(page.getByTestId("settings-dialog")).toHaveAttribute("data-view", "center");
    await expect(page.getByTestId("center-tab-dirty-local")).toHaveCount(0);
  });

  test("a port out of range: save switches to the tab that holds it", async ({ page }) => {
    await enableCenter(page);
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await dlg.getByRole("tab", { name: "この PC の center" }).click();
    await dlg.getByTestId("center-port").fill("70000");
    await dlg.getByRole("tab", { name: "状態" }).click();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeHidden();
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeVisible();
    await expect(dlg.getByTestId("center-port")).toBeVisible();
    await expect(dlg).toBeVisible();
  });
});
