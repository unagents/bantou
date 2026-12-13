import { test, expect } from "./fixtures";

// The on-screen keyboard is reproduced by replacing window.visualViewport's height (and offsetTop) and sending its
// resize / scroll events, as a phone browser does when the keyboard slides in.
test.use({ viewport: { width: 390, height: 844 } });

test("phone: the chat follows the keyboard (visual viewport) and comes back", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  const pageBox = page.getByTestId("phone-session-page");
  const bottom = async () => {
    const b = (await pageBox.boundingBox())!;
    return Math.round(b.y + b.height);
  };
  await expect.poll(bottom).toBe(844);

  // keyboard in: 344px of keyboard, the visual viewport is scrolled 40px down (iOS)
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => 500 });
    Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 40 });
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
  });
  await expect.poll(bottom).toBe(540);
  await expect.poll(async () => Math.round((await pageBox.boundingBox())!.y)).toBe(40);
  // the header and the input stay inside the visible part
  const top = (await page.getByTestId("phone-session-top").boundingBox())!;
  expect(top.y).toBeGreaterThanOrEqual(40);
  const input = (await page.locator(".xterm-helper-textarea").first().boundingBox())!;
  expect(input.y).toBeGreaterThanOrEqual(40);
  expect(input.y + input.height).toBeLessThanOrEqual(540);
  const term = (await page.getByTestId("terminal-page").boundingBox())!;
  expect(Math.round(term.y + term.height)).toBeLessThanOrEqual(540);

  // keyboard out: back to the bottom of the screen
  await page.evaluate(() => {
    const vv = window.visualViewport as unknown as Record<string, unknown>;
    delete vv.height;
    delete vv.offsetTop;
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect.poll(bottom).toBe(844);
  await expect.poll(async () => Math.round((await pageBox.boundingBox())!.y)).toBe(0);
});
