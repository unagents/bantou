import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// Phone width: the full-screen frame has square bottom corners and one background down to the screen's bottom edge
// (no other colour under it, no rounded element touching the bottom corners).
async function bottomCorners(page: Page) {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    return [[1, h - 1], [w - 2, h - 1], [1, h - 12], [w - 2, h - 12]].map(([x, y]) =>
      document.elementsFromPoint(x, y).map((e) => {
        const c = getComputedStyle(e);
        return { tag: e.tagName.toLowerCase(), id: e.getAttribute("data-testid") ?? "", cls: String(e.className).slice(0, 60), radius: [c.borderBottomLeftRadius, c.borderBottomRightRadius, c.borderTopLeftRadius, c.borderTopRightRadius].join(" "), bg: c.backgroundColor, overflow: c.overflow };
      }),
    );
  });
}

for (const size of [{ width: 390, height: 844 }, { width: 360, height: 740 }]) {
  test.describe(`phone ${size.width}x${size.height}: bottom corners`, () => {
    test.use({ viewport: size });
    for (const path of ["/", "/s/alpha"]) {
      test(`square and one colour at ${path}`, async ({ page, stack }) => {
        stack.setSessions(["alpha"]);
        await page.goto(path);
        if (path !== "/") await expect(page.getByTestId("conversation-session")).toBeVisible();
        else await page.waitForTimeout(500);
        const corners = await bottomCorners(page);
        console.log(path, size.width, JSON.stringify(corners.map((c) => c.map((e) => `${e.tag}[${e.id}.${e.cls.slice(0, 25)}] r=${e.radius} bg=${e.bg}`))));
        for (const stackAt of corners) {
          // Every element under the bottom corners is square.
          for (const e of stackAt) expect(e.radius, `${e.tag} ${e.id} ${e.cls}`).toBe("0px 0px 0px 0px");
        }
        // The frame's background reaches the bottom edge: the page background and the frame's are the same colour.
        const colours = await page.evaluate(() => {
          const frame = document.querySelector('[data-testid="conversation-session"]') ?? document.querySelector('[data-testid="phone-session-page"]') ?? document.body;
          return { frame: getComputedStyle(frame).backgroundColor, html: getComputedStyle(document.documentElement).backgroundColor, body: getComputedStyle(document.body).backgroundColor };
        });
        console.log(JSON.stringify(colours));
        if (path !== "/") {
          expect(colours.html).toBe(colours.frame);
          expect(colours.body).toBe(colours.frame);
          await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#020617");
        }
      });
    }
  });
}
