// J2-0109: (1) a stale focus record does not keep the header hidden; (2) the board keeps one notice line while the keyboard hides the rest.
import { test, expect } from "./fixtures";
import { putConversationSession, CONV } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const input = (page: import("@playwright/test").Page) => page.getByTestId("composer-input").first();

test.describe("stale focus 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the input leaves the DOM with the keyboard in; another input's keyboard does not keep the header hidden", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
    // the composer's input goes away without a focusout (as a session switch / a dialog does), then another input takes the keyboard
    await page.evaluate(() => {
      // no focusout reaches the page (what removal of a focused element can do in a browser)
      window.addEventListener("focusout", (e) => e.stopImmediatePropagation(), true);
      document.querySelector('[data-testid="composer-input"]')!.remove();
      const other = document.createElement("input");
      other.id = "other-input";
      document.body.appendChild(other);
      other.focus();
    });
    await expect(page.getByTestId("kbd-collapse").first()).not.toHaveAttribute("data-hidden", "");
    await resetVisual(page);
  });
});

test.describe("board notice 1180x820", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
  test("login needed: one line stays while the keyboard hides the band; none otherwise", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.center.tools.set("session_list", [
      { name: CONV, state: "connected", view: "conversation", auth: "login_required" },
      { name: "alpha", state: "connected" },
    ]);
    await page.goto(`/s/${CONV}`);
    await expect(input(page)).toBeVisible();
    await expect(page.getByTestId("kbd-notice-login")).toHaveCount(0);
    await input(page).focus();
    await setVisual(page, 820 - 330);
    await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
    await expect(page.getByTestId("kbd-notice-login")).toBeVisible();
    await page.getByTestId("kbd-notice-login-open").click();
    await expect(page.getByTestId("login-dialog")).toBeVisible();
  });
  test("nothing to tell: no notice while the keyboard is in", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await input(page).focus();
    await setVisual(page, 820 - 330);
    await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
    await expect(page.locator('[data-testid^="kbd-notice-"]')).toHaveCount(0);
  });
});
