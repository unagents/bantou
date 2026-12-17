// J1-0109: while the keyboard hides the header: hidden buttons are out of the tab order; reduced motion does not slide;
// the temporary chat shows a small mark (the band is hidden); a narrow 1-row composer hides the temp button.
import { test, expect } from "./fixtures";
import { putConversationSession, CONV } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const input = (page: import("@playwright/test").Page) => page.getByTestId("composer-input").first();

test.describe("390x844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tab never stays in the header or band while it is hidden (it may enter once it is shown again)", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
    // Focus moving from the input to a header button brings the header back (150ms); entering it is right only if it is really visible then.
    const insideHidden: boolean[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press(i % 2 ? "Tab" : "Shift+Tab");
      const shown = await page
        .waitForFunction(
          () => {
            const el = document.activeElement?.closest('[data-testid="kbd-collapse"]');
            if (!el) return true;
            return !el.hasAttribute("data-hidden") && !el.closest("[inert]") && el.getBoundingClientRect().height > 0;
          },
          undefined,
          { timeout: 1500 },
        )
        .then(() => true, () => false);
      insideHidden.push(!shown);
    }
    expect(insideHidden.some(Boolean)).toBe(false);
  });

  test("prefers-reduced-motion: the header does not slide", async ({ page, stack }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    const col = page.getByTestId("kbd-collapse").first();
    expect(await col.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0s");
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(col).toHaveAttribute("data-hidden", "");
    expect(await col.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0s");
    expect(await col.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(0);
    // and without the preference it does slide
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await col.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toBe("0s");
  });

  test("temp chat: the band hides with the keyboard, a small mark (<= 20px) appears; main shows none", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.setTempChat(true, null);
    await page.goto(`/s/${CONV}`);
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("status-bar").first()).toBeHidden();
    await expect(page.getByTestId("temp-key-marker")).toHaveCount(0);
    await input(page).blur();
    await resetVisual(page);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("temp-key-marker")).toHaveCount(0);
    await input(page).filter({ visible: true }).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("temp-band")).toBeHidden();
    const mark = page.getByTestId("temp-key-marker");
    await expect(mark).toBeVisible();
    await expect(mark).toHaveText("一時チャット");
    expect(Math.round((await mark.boundingBox())!.height)).toBeLessThanOrEqual(20);
    await input(page).filter({ visible: true }).blur();
    await resetVisual(page);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(mark).toHaveCount(0);
    stack.setTempChat(false);
  });
});

test.describe("320x568", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  test("one row: no temp button, the input is >= 120px; two rows (focus): the button is back", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.setTempChat(true, null);
    await page.goto(`/s/${CONV}`);
    await expect(input(page)).toBeVisible();
    await expect(page.getByTestId("composer-temp")).toHaveCount(0);
    expect((await input(page).boundingBox())!.width).toBeGreaterThanOrEqual(120);
    await input(page).focus();
    await expect(page.getByTestId("composer-temp")).toBeVisible();
    stack.setTempChat(false);
  });
});
