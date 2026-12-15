// iPad landscape (PC width, touch): the header and the composer stay inside the visible part with the keyboard in / out,
// Safari's bars, and a rotation. A mouse PC (pointer: fine) is left as it was.
import { test, expect } from "./fixtures";
import { putConversationSession } from "./conversation-session.shared";
import { CONV, expectFits, resetVisual, setVisual } from "./viewport-fit.shared";

const TOUCH = [
  { w: 1180, h: 820 },
  { w: 1133, h: 744 },
  { w: 1366, h: 1024 },
];

for (const { w, h } of TOUCH) {
  test.describe(`touch ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    test("header and composer fit: no keyboard, keyboard, Safari bar, closed, rotated", async ({ page, stack }) => {
      putConversationSession(stack);
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("composer-input").first()).toBeVisible();
      await expectFits(page, "header", h);
      // keyboard (landscape ~400px) and moved offsetTop
      await setVisual(page, h - 400, 0);
      await expectFits(page, "header", h - 400, 0);
      await setVisual(page, h - 400, 60);
      await expectFits(page, "header", h - 400, 60);
      // Safari's address bar takes ~80px of what 100vh counts
      await setVisual(page, h - 80, 0);
      await expectFits(page, "header", h - 80, 0);
      await resetVisual(page);
      await expectFits(page, "header", h);
      // rotated to portrait (phone page below 1024px is another spec); rotate wide -> wide
      await page.setViewportSize({ width: h < 1000 ? 1366 : 1180, height: 800 });
      await expectFits(page, "header", 800);
    });
  });
}

test.describe("mouse 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("unchanged: not pinned, the board is 100vh", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("composer-input").first()).toBeVisible();
    await expect(page.getByTestId("app-frame")).not.toHaveAttribute("data-keyboard-follow", "");
    expect(await page.getByTestId("app-frame").evaluate((el) => getComputedStyle(el).position)).toBe("static");
    await expectFits(page, "header", 900);
  });
});
