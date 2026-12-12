import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// PC width: the main screen is two columns (session list | terminal). The session's changes open from the session bar's
// "Changes" button in a dialog; there is no changes column.

const openButton = (page: Page) => page.getByTestId("session-bar").getByTestId("session-changes-open");
const dialog = (page: Page) => page.getByRole("dialog");
/** The panel's own list (the element that should scroll inside the dialog): the panel's child that holds the items. */
const PANEL_LIST = "[data-testid=changes-panel] > div:has([data-testid=changes-item])";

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

  test("with 40 changes, the panel's list scrolls inside the dialog and the dialog's title stays in view", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", Array.from({ length: 40 }, (_, i) => ({ name: `change-${String(i).padStart(2, "0")}`, title: null, status: null })));
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page).getByTestId("changes-item")).toHaveCount(40);
    await expect.poll(() => dialog(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    const list = dialog(page).locator(PANEL_LIST);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const title = dialog(page).getByRole("heading", { name: "alpha の Changes" });
    const before = (await title.boundingBox())!;
    await list.hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(dialog(page).getByTestId("changes-item").last()).toBeInViewport();
    await expect(title).toBeInViewport({ ratio: 1 });
    expect((await title.boundingBox())!.y).toBe(before.y);
    // the list is the only thing in the dialog that scrolled
    expect(await dialog(page).evaluate((root, selector) => [root, ...root.querySelectorAll("*")].filter((el) => el.scrollTop > 0 && !el.matches(selector)).length, PANEL_LIST)).toBe(0);
  });

  test("the dialog has one title (no heading of the panel's own) and the panel has no left border", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", [{ name: "add-login", title: null, status: null }]);
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page).getByTestId("changes-item")).toHaveCount(1);
    await expect(dialog(page).getByRole("heading")).toHaveText(["alpha の Changes"]);
    expect(await dialog(page).getByTestId("changes-panel").evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe("0px");
  });

  test("picking another session while the dialog is open closes it", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    stack.center.tools.set("session_changes", [{ name: "add-login", title: null, status: null }]);
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page).getByTestId("changes-item")).toHaveCount(1);
    // the dialog is modal: the row is clicked from script (as another way of picking would)
    await page.locator('[data-testid="side-row"][data-name="beta"]').dispatchEvent("click");
    await expect(page.getByTestId("session-bar")).toHaveAttribute("data-session", "beta");
    await expect(dialog(page)).toHaveCount(0);
  });

  test("the session leaving the list while the dialog is open closes it", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    stack.center.tools.set("session_changes", [{ name: "add-login", title: null, status: null }]);
    await page.goto("/s/alpha");
    await openButton(page).click();
    await expect(dialog(page).getByTestId("changes-item")).toHaveCount(1);
    await expect.poll(() => stack.center.gets).toBeGreaterThan(0);
    stack.setSessions(["beta"]);
    await stack.pushSessionsEvent("removed", "alpha");
    await expect(page.locator('[data-testid="side-row"][data-name="alpha"]')).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
  });
});
