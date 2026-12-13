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

// The header part (session bar, tools, the chat / Changes tabs, and the image attach button at the top of the chat)
// keeps its place from the visible top and its size while the keyboard is in; only the chat's bottom edge moves.
for (const offsetTop of [0, 40]) {
  test(`phone: the header part stays put while the keyboard is in (offsetTop ${offsetTop})`, async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.locator(".xterm").first()).toBeVisible();
    const ids = ["phone-session-top", "phone-session-tools", "phone-session-tabs", "phone-tab-chat", "phone-tab-changes", "terminal-attach"];
    const vvTop = () => page.evaluate(() => Math.round(window.visualViewport!.offsetTop));
    const measure = async () => {
      const t = await vvTop();
      const out: Record<string, number[]> = {};
      for (const id of ids) {
        const b = (await page.getByTestId(id).boundingBox())!;
        out[id] = [Math.round(b.y - t), Math.round(b.x), Math.round(b.width), Math.round(b.height)];
      }
      return out;
    };
    const before = await measure();
    const termBefore = (await page.getByTestId("terminal-page").boundingBox())!;

    await page.evaluate((top) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "height", { configurable: true, get: () => 500 });
      Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => top });
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    }, offsetTop);
    const pageBox = page.getByTestId("phone-session-page");
    await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(500);
    expect(await measure()).toEqual(before);
    // the chat: the top edge stays, only the bottom edge comes up to right above the keyboard
    const term = (await page.getByTestId("terminal-page").boundingBox())!;
    expect(Math.round(term.y - offsetTop)).toBe(Math.round(termBefore.y));
    expect(Math.round(term.y + term.height)).toBe(500 + offsetTop);
    expect(term.height).toBeLessThan(termBefore.height);

    // the Changes tab: the header part is in the same place too
    await page.getByTestId("phone-tab-changes").click();
    await expect(page.getByTestId("phone-pane-changes")).toBeVisible();
    for (const id of ["phone-session-top", "phone-session-tools", "phone-session-tabs"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect([Math.round(b.y - offsetTop), Math.round(b.x), Math.round(b.width), Math.round(b.height)]).toEqual(before[id]);
    }
    const pane = (await page.getByTestId("phone-pane-changes").boundingBox())!;
    expect(Math.round(pane.y - offsetTop)).toBe(Math.round(termBefore.y));
    expect(Math.round(pane.y + pane.height)).toBe(500 + offsetTop);
  });
}
