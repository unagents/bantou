// The header and the composer stay inside the visible part (visualViewport) on touch devices at any width (iPad landscape = PC width).
import type { Page } from "@playwright/test";

import { expect } from "./fixtures";
import { CONV } from "./conversation-session.shared";

/** Replace the visual viewport's height / offsetTop (the keyboard, Safari's bars), as the phone's keyboard spec does. */
export const setVisual = (page: Page, height: number, offsetTop = 0) =>
  page.evaluate(([h, t]) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => h });
    Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => t });
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
  }, [height, offsetTop] as const);

export const resetVisual = (page: Page) =>
  page.evaluate(() => {
    const vv = window.visualViewport as unknown as Record<string, unknown>;
    delete vv.height;
    delete vv.offsetTop;
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });

/** Two frames drawn: a ResizeObserver / a scroll event runs in a frame, so a place read before that is one nobody sees. */
export const drawn = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20)))));

/** The header's slide (keyboard in / out) is over and drawn. */
export async function slideDone(page: Page) {
  await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="kbd-collapse"]')).every((e) => e.getAnimations().length === 0))).toBe(true);
  await drawn(page);
}

/** The header (`top`) and the composer's input are both inside [offsetTop, offsetTop + height], and the page itself does not scroll. */
export async function expectFits(page: Page, top: string, height: number, offsetTop = 0) {
  await expect
    .poll(async () => {
      const h = await page.locator(top).first().boundingBox();
      const c = await page.getByTestId("composer-input").first().boundingBox();
      if (!h || !c) return "missing";
      const ok = h.y >= offsetTop - 0.5 && h.y + h.height <= offsetTop + height + 0.5 && c.y >= offsetTop - 0.5 && c.y + c.height <= offsetTop + height + 0.5;
      const scrolled = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1 || window.scrollY !== 0);
      return ok && !scrolled ? "fit" : `h=${Math.round(h.y)}+${Math.round(h.height)} c=${Math.round(c.y)}+${Math.round(c.height)} visible=${offsetTop}..${offsetTop + height} scrolled=${scrolled}`;
    })
    .toBe("fit");
}

export { CONV };
