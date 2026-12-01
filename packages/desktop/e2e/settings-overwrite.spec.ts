import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

type Mock = { center: Record<string, unknown> };

/** Run `fn(mock)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) =>
      new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

test.describe("settings dialog: replacing the saved connection target", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = false;
      m.center.remote = { url: "http://old-host:7910/mcp", token: "tok-old-remote-0123" };
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-remote-current")).toContainText("http://old-host:7910/mcp");
  });

  test("typing a new IP, bearer and port replaces the old target: one save, and it shows again after reopening", async ({ page }) => {
    await page.getByTestId("center-server-host").fill("new-host");
    await page.getByTestId("center-server-token").fill("tok-new-remote-4567");
    await page.getByTestId("center-server-port").fill("8000");
    // the old remote is dropped in the same save
    await page.getByTestId("center-remote-clear").click();
    await expect(page.getByTestId("settings-save")).toBeEnabled();
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    const center = await mock(page, (m) => m.center);
    expect(center.server).toEqual({ host: "new-host", port: 8000, token: "tok-new-remote-4567" });
    expect(center).not.toHaveProperty("remote");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-server-host")).toHaveValue("new-host");
    await expect(page.getByTestId("center-server-token")).toHaveValue("tok-new-remote-4567");
    await expect(page.getByTestId("center-server-port")).toHaveValue("8000");
    await expect(page.getByTestId("center-remote-current")).toHaveCount(0);
    await expect(page.getByTestId("settings-save")).toBeDisabled();
  });

  test("editing one field of a saved target keeps the others", async ({ page }) => {
    await page.getByTestId("center-server-host").fill("a-host");
    await page.getByTestId("center-server-token").fill("tok-a-0123");
    await page.getByTestId("center-server-host").fill("b-host");
    await expect(page.getByTestId("center-server-token")).toHaveValue("tok-a-0123");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect((await mock(page, (m) => m.center)).server).toEqual({ host: "b-host", token: "tok-a-0123" });
  });
});
