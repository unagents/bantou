import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// PC width: the main screen is two columns (session list | terminal). The session's changes open from the session bar's
// "Changes" button in a dialog; there is no changes column.

const openButton = (page: Page) => page.getByTestId("session-bar").getByTestId("session-changes-open");
const dialog = (page: Page) => page.getByRole("dialog");

test.describe("PC width: two columns, changes in a dialog", () => {
  test("the main screen has the session list and the terminal only; no changes column", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", [{ name: "add-login", title: "ログインを足す", status: "in-progress" }]);
    await page.goto("/s/alpha");
    await expect(page.getByTestId("session-main")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "セッション一覧" })).toBeVisible();
    await expect(page.locator(".xterm").first()).toBeVisible();
    await expect(page.getByTestId("changes-panel")).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Changes" })).toHaveCount(0);
    // the row's columns: the list's nav and the session's main (the resizer between them is not a column)
    await expect(page.getByTestId("pane-row").locator(":scope > div > :is(nav, main, aside)")).toHaveCount(2);
  });

  test("the bar's Changes button opens a dialog with the session's changes", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", [
      { name: "add-login", title: "ログインを足す", status: "in-progress" },
      { name: "fix-logout", title: null, status: null },
    ]);
    await page.goto("/s/alpha");
    await expect(openButton(page)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await openButton(page).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText("alpha の Changes");
    const panel = dialog(page).getByTestId("changes-panel");
    await expect(panel.getByTestId("changes-item")).toHaveCount(2);
    await expect(panel.getByTestId("changes-item-name")).toHaveText(["add-login", "fix-logout"]);
    await expect(panel.getByTestId("changes-item-title")).toHaveText(["ログインを足す"]);
  });

  test("with no changes, the dialog says so", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", []);
    await page.goto("/s/alpha");
    await openButton(page).click();
    const panel = dialog(page).getByTestId("changes-panel");
    await expect(panel.getByTestId("changes-empty")).toBeVisible();
    await expect(panel.getByTestId("changes-item")).toHaveCount(0);
  });

  test("the dialog closes with its close button", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: /close|閉じる/i }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(openButton(page)).toBeVisible();
  });

  test("the dialog closes with Esc", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });
});
