// B-0109: the DOM watch of the keyboard-hide logic runs only while the keyboard is in and the composer input is focused
// (never on the whole document); none at PC / without the keyboard.
import { test, expect } from "./fixtures";
import { putConversationSession, CONV } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const track = () => {
  const w = window as unknown as { __mo: Set<MutationObserver>; __moBody: number };
  w.__mo = new Set();
  w.__moBody = 0;
  const orig = MutationObserver.prototype.observe;
  const disc = MutationObserver.prototype.disconnect;
  MutationObserver.prototype.observe = function (this: MutationObserver, target: Node, opts?: MutationObserverInit) {
    if (target === document.body || target === document.documentElement || target === document) {
      if (opts?.subtree) w.__moBody++;
    }
    w.__mo.add(this);
    return orig.call(this, target, opts);
  };
  MutationObserver.prototype.disconnect = function (this: MutationObserver) {
    w.__mo.delete(this);
    return disc.call(this);
  };
};
const live = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __mo: Set<unknown> }).__mo.size);
const bodyWatch = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __moBody: number }).__moBody);

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("observer runs only with keyboard + focus, never on the document subtree", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.addInitScript(track);
    await page.goto(`/s/${CONV}`);
    const input = page.getByTestId("composer-input").first();
    await expect(input).toBeVisible();
    const base = await live(page);
    await input.focus();
    expect(await live(page)).toBe(base);
    await setVisual(page, 844 - 380);
    await expect.poll(() => live(page)).toBe(base + 1);
    await resetVisual(page);
    await expect.poll(() => live(page)).toBe(base);
    expect(await bodyWatch(page)).toBe(0);
  });
});

test.describe("pc", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
  test("no observer at PC", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.addInitScript(track);
    await page.goto(`/s/${CONV}`);
    const input = page.getByTestId("composer-input").first();
    await expect(input).toBeVisible();
    const base = await live(page);
    await input.focus();
    expect(await live(page)).toBe(base);
    expect(await bodyWatch(page)).toBe(0);
  });
});
