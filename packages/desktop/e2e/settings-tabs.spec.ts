import type { Page } from "@playwright/test";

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

  test("center opens the center view; the 5 tabs switch the panels", async ({ page }) => {
    await enableCenter(page);
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    // the testid on the UTabs items is not rendered on the triggers (see report): find them by role and label
    const tab = (name: string) => dlg.getByRole("tab", { name, exact: true });
    for (const t of ["状態", "この PC の center", "共通の設定", "MCPツール", "OpenSpec"]) await expect(tab(t)).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
    await tab("この PC の center").click();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeHidden();
    await tab("共通の設定").click();
    await expect(dlg.getByTestId("center-common-section")).toBeVisible();
    await expect(dlg.getByTestId("center-tab-panel-local")).toBeHidden();
    await tab("MCPツール").click();
    await expect(dlg.getByTestId("center-mcp-tools-section")).toBeVisible();
    await expect(dlg.getByTestId("mcp-tools-add")).toBeVisible();
    await expect(dlg.getByTestId("center-common-section")).toBeHidden();
    await tab("OpenSpec").click();
    await expect(dlg.getByTestId("center-openspec-section")).toBeVisible();
    await expect(dlg.getByTestId("center-mcp-tools-section")).toBeHidden();
    await expect(dlg.getByTestId("center-common-section")).toBeHidden();
  });

  test("center を更新 opens the center view on the status tab", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-center-update").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
  });

  test("this PC's center off: no 「この PC の center」 tab (and no note in its place)", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    const tab = (name: string) => dlg.getByRole("tab", { name, exact: true });
    for (const t of ["状態", "共通の設定", "MCPツール", "OpenSpec"]) await expect(tab(t)).toBeVisible();
    await expect(tab("この PC の center")).toHaveCount(0);
    await expect(dlg.getByTestId("center-local-off")).toHaveCount(0);
  });
});

type UpdateMock = { center: { enabled: boolean }; centerUpdateCalls: string[]; emitter: (event: string, payload: unknown) => void };
const updateMock = (page: Page, fn: string) =>
  page.evaluate((src) => new Function("m", src)((window as unknown as { __BANTOU_MOCK__: UpdateMock }).__BANTOU_MOCK__), fn);
const checks = async (page: Page) =>
  ((await updateMock(page, "return m.centerUpdateCalls")) as string[]).filter((c) => c === "CheckCenterUpdate").length;
// the page listens once it is mounted: the event is sent only when someone listens to it
const menuCenterUpdate = async (page: Page) => {
  await expect.poll(() => updateMock(page, 'return m.listenerIds("menu:open-center-update").length')).toBeGreaterThan(0);
  await updateMock(page, 'm.emitter("menu:open-center-update", null)');
};

test.describe("menu 「center を更新...」", () => {
  test("opens the center view on 状態 and checks once", async ({ page }) => {
    await page.goto("/");
    await updateMock(page, "m.center.enabled = true");
    await menuCenterUpdate(page);
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
    await expect.poll(() => checks(page)).toBe(1);
    await page.waitForTimeout(500);
    expect(await checks(page)).toBe(1);
  });

  test("with the center view open on another tab: back to 状態, checks again", async ({ page }) => {
    await page.goto("/");
    await updateMock(page, "m.center.enabled = true");
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("center-update")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await checks(page)).toBe(0);
    await dlg.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeHidden();
    await menuCenterUpdate(page);
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
    await expect.poll(() => checks(page)).toBe(1);
    // and again from another tab
    await dlg.getByRole("tab", { name: "OpenSpec", exact: true }).click();
    await menuCenterUpdate(page);
    await expect(dlg.getByTestId("center-tab-panel-status")).toBeVisible();
    await expect.poll(() => checks(page)).toBe(2);
  });
});

// the port field shows only while this PC's center is on: turn it on in 接続 and save first
async function enableCenter(page: Page) {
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

type CenterMock = { center: { enabled: boolean; port: number; server?: { host: string; port?: number } } };
const centerMock = (page: Page, fn: string) =>
  page.evaluate((src) => new Function("m", src)((window as unknown as { __BANTOU_MOCK__: CenterMock }).__BANTOU_MOCK__), fn);

test.describe("each view's save looks at its own fields", () => {
  test("center view: a wrong server port (a 接続 field) is named, with where to fix it", async ({ page }) => {
    await page.goto("/");
    await centerMock(page, 'm.center.server = { host: "100.64.0.20", port: 70000 }');
    await page.getByTestId("open-center").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg).toHaveAttribute("data-view", "center");
    await dlg.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    await dlg.getByTestId("center-common-instructions").fill("共通の指示");
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("settings-error")).toContainText("「接続」の画面で server の port を直して");
    await expect(dlg).toBeVisible();
  });

  test("connect view: a wrong port of this PC's center (not shown there) does not hold its save", async ({ page }) => {
    await page.goto("/");
    await centerMock(page, "m.center.port = 70000");
    await page.getByTestId("open-settings").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("center-server-host")).toBeVisible();
    await expect(dlg.getByTestId("settings-save")).toBeDisabled(); // nothing changed
    await dlg.getByTestId("center-server-host").fill("100.64.0.21");
    await expect(dlg.getByTestId("settings-save")).toBeEnabled();
    // its own field's error does hold it
    await dlg.getByTestId("center-server-port").fill("70000");
    await expect(dlg.getByTestId("settings-save")).toBeDisabled();
    await dlg.getByTestId("center-server-port").fill("7911");
    await expect(dlg.getByTestId("settings-save")).toBeEnabled();
    await dlg.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    expect(await centerMock(page, "return m.center.server")).toMatchObject({ host: "100.64.0.21", port: 7911 });
  });
});
