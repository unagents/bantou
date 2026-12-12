import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { MockBantou } from "./mock/bantou";
import { boardSeed, defaultSeed } from "./seed";

/** The open tooltip (reka renders it in a portal). */
const tip = (page: Page) => page.locator("[data-reka-popper-content-wrapper]");

test.describe("a normal launch", () => {
  test("the header has no network notice", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("open-settings")).toBeVisible();
    await expect(page.getByTestId("network-notice")).toHaveCount(0);
  });
});

test.describe("the app runs under a responsible process that is gone (restart after an update)", () => {
  test.use({ seed: { ...defaultSeed, lanBlockedByRelaunch: true } });

  test("the header's notice says to quit and start again", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("network-notice").hover();
    await expect(tip(page)).toContainText("更新後の再起動で LAN 宛ての通信が遮断されている。bantou を終了して起動し直す");
    await expect(tip(page)).not.toContainText("ローカルネットワーク");
  });
});

test.describe("EHOSTUNREACH on the way to the center", () => {
  test.use({ seed: boardSeed });

  test("the header's notice asks to check the Local Network permission; it goes when the center answers again", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("side-row")).toHaveCount(3);
    await expect(page.getByTestId("network-notice")).toHaveCount(0);
    await page.evaluate(() => {
      (window as unknown as { __BANTOU_MOCK__: MockBantou }).__BANTOU_MOCK__.centerUnreachableError =
        "http://center.invalid/graphql に接続できない: error sending request: client error (Connect): tcp connect error: No route to host (os error 65) [EHOSTUNREACH]";
    });
    // any click in the window re-reads the center first
    await page.locator("header h1").click();
    await page.getByTestId("network-notice").hover();
    await expect(tip(page)).toContainText("ローカルネットワークの許可を確認");
    await expect(tip(page)).not.toContainText("更新後の再起動");
    await page.evaluate(() => {
      (window as unknown as { __BANTOU_MOCK__: MockBantou }).__BANTOU_MOCK__.centerUnreachableError = null;
    });
    await page.locator("header h1").click();
    await expect(page.getByTestId("network-notice")).toHaveCount(0);
  });

  test("another error shows no notice", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      (window as unknown as { __BANTOU_MOCK__: MockBantou }).__BANTOU_MOCK__.centerUnreachableError =
        "http://center.invalid/graphql に接続できない: error sending request: client error (Connect): tcp connect error: Connection refused (os error 61)";
    });
    await page.locator("header h1").click();
    await expect(page.getByTestId("side-unreachable")).toBeVisible();
    await expect(page.getByTestId("network-notice")).toHaveCount(0);
  });
});
