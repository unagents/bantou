import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { defaultSeed } from "./seed";

/** The open tooltip (reka renders it in a portal). */
const tip = (page: Page) => page.locator("[data-reka-popper-content-wrapper]");

test.describe("EHOSTUNREACH on the broker", () => {
  test.use({
    seed: {
      ...defaultSeed,
      broker: {
        connected: false,
        peer_id: null,
        error:
          "error sending request for url (http://192.168.1.10:7901/register): tcp connect error: No route to host (os error 65) [EHOSTUNREACH]",
      },
    },
  });

  test("the messenger tooltip asks to check the Local Network permission", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("messenger-status").hover();
    await expect(tip(page)).toContainText("ローカルネットワークの許可を確認");
    await expect(tip(page)).toContainText("os error 65");
  });
});

test.describe("other broker errors", () => {
  test.use({
    seed: { ...defaultSeed, broker: { connected: false, peer_id: null, error: "Connection refused (os error 61)" } },
  });

  test("the tooltip shows the error without the permission hint", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("messenger-status").hover();
    await expect(tip(page)).toContainText("Connection refused");
    await expect(tip(page)).not.toContainText("ローカルネットワーク");
  });
});

test.describe("only the marker (a probe hit EHOSTUNREACH, the poller then fell back to 127.0.0.1)", () => {
  test.use({
    seed: {
      ...defaultSeed,
      broker: {
        connected: false,
        peer_id: null,
        // No "No route to host" / "os error 65": only the marker `broker.rs` appends.
        error: "error sending request for url (http://127.0.0.1:7901/register): tcp connect error: Connection refused (os error 61) [EHOSTUNREACH]",
      },
    },
  });

  test("the marker alone triggers the permission hint", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("messenger-status").hover();
    await expect(tip(page)).toContainText("ローカルネットワークの許可を確認");
    await expect(tip(page)).toContainText("Connection refused");
  });
});

test.describe("the app runs under a responsible process that is gone (restart after an update)", () => {
  test.use({ seed: { ...defaultSeed, lanBlockedByRelaunch: true } });

  test("the messenger tooltip says to quit and start again, even while the broker is connected", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("messenger-status").hover();
    await expect(tip(page)).toContainText("更新後の再起動で LAN 宛ての通信が遮断されている。bantou を終了して起動し直す");
    await expect(tip(page)).toContainText("bantou-core @ http://mock:7901");
  });
});

test.describe("the same, in a window without a folder", () => {
  test.use({ seed: { ...defaultSeed, dir: null, lanBlockedByRelaunch: true } });

  test("the line is shown without a workspace too", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "フォルダを開く" })).toBeVisible();
    await page.getByTestId("messenger-status").hover();
    await expect(tip(page)).toContainText("更新後の再起動で LAN 宛ての通信が遮断されている。bantou を終了して起動し直す");
  });
});

test.describe("a normal launch, in a window without a folder", () => {
  test.use({ seed: { ...defaultSeed, dir: null } });

  test("no messenger status without a workspace", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "フォルダを開く" })).toBeVisible();
    await expect(page.getByTestId("messenger-status")).toHaveCount(0);
  });
});
