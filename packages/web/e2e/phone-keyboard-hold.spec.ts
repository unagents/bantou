import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The on-screen keyboard (visualViewport made shorter at the same width) must not resize the pty: another viewer of the
// session (the desktop) would be squeezed every time. The chat's visible part shrinks and shows the terminal's last line.
test.use({ viewport: { width: 390, height: 844 } });

async function setVv(page: Page, height: number | null, width: number | null = null) {
  await page.evaluate(
    ([h, w]) => {
      const vv = window.visualViewport as unknown as Record<string, unknown>;
      if (h === null) delete vv.height;
      else Object.defineProperty(vv, "height", { configurable: true, get: () => h });
      if (w === null) delete vv.width;
      else Object.defineProperty(vv, "width", { configurable: true, get: () => w });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    },
    [height, width] as const,
  );
}

async function lastLineInSight(page: Page, text: string) {
  const row = page.locator('[data-testid="terminal"] .xterm-rows > div', { hasText: text }).last();
  const r = (await row.boundingBox())!;
  const pane = (await page.getByTestId("terminal").boundingBox())!;
  return r.y >= pane.y - 1 && r.y + r.height <= pane.y + pane.height + 1;
}

for (const steps of [[500], [700, 600, 500]]) {
  test(`phone: the keyboard sends no terminal resize (${steps.join(" → ")})`, async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.locator(".xterm").first()).toBeVisible();
    const sent = () => stack.resizes.filter((r) => r.session === "alpha").length;
    await expect.poll(sent).toBeGreaterThan(0);
    const lines = Array.from({ length: 80 }, (_, i) => `row-${String(i).padStart(2, "0")}`).join("\r\n");
    stack.pushOutput("alpha", lines);
    await expect(page.getByTestId("terminal")).toContainText("row-79");
    await page.waitForTimeout(400);
    const before = sent();
    const rowsBefore = await page.locator('[data-testid="terminal"] .xterm-rows > div').count();

    for (const h of steps) {
      await setVv(page, h);
      await page.waitForTimeout(60);
    }
    const pageBox = page.getByTestId("phone-session-page");
    await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(500);
    await page.waitForTimeout(400);
    expect(sent()).toBe(before);
    expect(await page.locator('[data-testid="terminal"] .xterm-rows > div').count()).toBe(rowsBefore);
    await expect.poll(() => lastLineInSight(page, "row-79")).toBe(true);
    // new output while the keyboard is in stays in sight too
    stack.pushOutput("alpha", "\r\nrow-80");
    await expect(page.getByTestId("terminal")).toContainText("row-80");
    await expect.poll(() => lastLineInSight(page, "row-80")).toBe(true);

    await setVv(page, null);
    await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(844);
    await page.waitForTimeout(400);
    expect(sent()).toBe(before);
    expect(await page.getByTestId("terminal").evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test("phone: a width change (rotation) still fits and sends the size", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  const sent = () => stack.resizes.filter((r) => r.session === "alpha").length;
  await expect.poll(sent).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const before = sent();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(sent).toBeGreaterThan(before);
});

const isDefault = (r: { cols: number; rows: number }) => r.cols === 80 && r.rows === 24;

test("phone: a terminal mounted while the keyboard is in (session switch) sends nothing until the keyboard closes", async ({ page, stack }) => {
  const start = stack.resizes.length;
  const got = () => stack.resizes.slice(start);
  stack.setSessions(["alpha", "beta"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await expect.poll(() => got().filter((r) => r.session === "alpha").length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const full = got().filter((r) => r.session === "alpha").at(-1)!;
  await setVv(page, 500);
  await expect.poll(async () => Math.round((await page.getByTestId("phone-session-page").boundingBox())!.height)).toBe(500);
  // the page stays (client-side navigation): the keyboard is still in while beta's TerminalView is mounted
  await page.evaluate(() => (document.querySelector("#__nuxt") as unknown as { __vue_app__: { config: { globalProperties: { $router: { push(p: string): Promise<unknown> } } } } }).__vue_app__.config.globalProperties.$router.push("/s/beta"));
  await expect(page).toHaveURL(/\/s\/beta$/);
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(got().filter((r) => r.session === "beta")).toEqual([]);
  // the shown columns follow the pane's width while held (nothing cut off at the side)
  const widths = await page.getByTestId("terminal").evaluate((el) => ({ screen: el.querySelector(".xterm-screen")!.clientWidth, pane: el.clientWidth }));
  expect(widths.screen).toBeLessThanOrEqual(widths.pane);
  await setVv(page, null);
  await expect.poll(() => got().filter((r) => r.session === "beta").length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const all = got();
  console.log("terminalResize (switch in hold):", JSON.stringify(all));
  expect(all.filter(isDefault)).toEqual([]);
  expect(all.filter((r) => r.rows !== full.rows)).toEqual([]);
  expect(got().filter((r) => r.session === "beta")).toEqual([{ session: "beta", cols: full.cols, rows: full.rows }]);
});

test("phone: opened with the keyboard already in, the shrunk size and 80x24 are never sent", async ({ page, stack }) => {
  const start = stack.resizes.length;
  const got = () => stack.resizes.slice(start);
  stack.setSessions(["alpha"]);
  await page.addInitScript(() => {
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => 500 });
  });
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.waitForTimeout(600);
  expect(got()).toEqual([]);
  await setVv(page, null);
  await expect.poll(() => got().length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  console.log("terminalResize (opened with keyboard):", JSON.stringify(got()));
  expect(got()).toHaveLength(1);
  expect(isDefault(got()[0]!)).toBe(false);
  // rows for the full 844px page, not for the 500px left above the keyboard
  expect(got()[0]!.rows).toBeGreaterThan(35);
});

test("phone: a pinch zoom (scale not 1) moves nothing and sends no resize", async ({ page, stack }) => {
  const start = stack.resizes.length;
  const got = () => stack.resizes.slice(start);
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await expect.poll(() => got().length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const before = got().length;
  const pageBox = page.getByTestId("phone-session-page");
  const box0 = (await pageBox.boundingBox())!;
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "scale", { configurable: true, get: () => 2 });
    Object.defineProperty(vv, "height", { configurable: true, get: () => 422 });
    Object.defineProperty(vv, "width", { configurable: true, get: () => 195 });
    Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 200 });
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(500);
  const box1 = (await pageBox.boundingBox())!;
  expect(Math.round(box1.y)).toBe(Math.round(box0.y));
  expect(Math.round(box1.height)).toBe(Math.round(box0.height));
  expect(got().length).toBe(before);
});
