import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Keyboard in: the bottom of the terminal's content (rows a TUI draws below its input line, not only the cursor's row)
// sits whole above the keyboard, with a small gap.
test.use({ viewport: { width: 390, height: 844 } });

async function setVv(page: Page, height: number | null, offsetTop = 0) {
  await page.evaluate(
    ([h, top]) => {
      const vv = window.visualViewport as unknown as Record<string, unknown>;
      if (h === null) {
        delete vv.height;
        delete vv.offsetTop;
      } else {
        Object.defineProperty(vv, "height", { configurable: true, get: () => h });
        Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => top });
      }
      window.visualViewport!.dispatchEvent(new Event("resize"));
      window.visualViewport!.dispatchEvent(new Event("scroll"));
    },
    [height, offsetTop] as const,
  );
}

// Distance (px) from the row's bottom edge to the visible bottom (vv offsetTop + height); null when the row is not whole in sight.
async function gapBelow(page: Page, text: string, visTop: number, visBottom: number) {
  const row = page.locator('[data-testid="terminal"] .xterm-rows > div', { hasText: text }).last();
  const r = await row.boundingBox();
  const pane = (await page.getByTestId("terminal").boundingBox())!;
  if (!r) return null;
  const top = Math.max(visTop, pane.y);
  const bottom = Math.min(visBottom, pane.y + pane.height);
  if (r.y < top - 0.5 || r.y + r.height > bottom + 0.5) return null;
  return visBottom - (r.y + r.height);
}

for (const [h, top] of [
  [500, 0],
  [450, 40],
] as const) {
  test(`phone keyboard (${h}px, offsetTop ${top}): rows below the cursor stay in sight above the keyboard`, async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.locator(".xterm").first()).toBeVisible();
    const sent = () => stack.resizes.filter((r) => r.session === "alpha").length;
    await expect.poll(sent).toBeGreaterThan(0);
    const lines = Array.from({ length: 80 }, (_, i) => `row-${String(i).padStart(2, "0")}`).join("\r\n");
    // input line, then 3 rows below it (box edge, hint, status); the cursor goes back up to the input line
    stack.pushOutput("alpha", `${lines}\r\n> input-line\r\n-box-edge-\r\nhint-row\r\nstatus-row\x1b[3A\r\x1b[12C`);
    await expect(page.getByTestId("terminal")).toContainText("status-row");
    await page.waitForTimeout(400);
    const before = sent();

    await setVv(page, h, top);
    await expect.poll(async () => Math.round((await page.getByTestId("phone-session-page").boundingBox())!.height)).toBe(h);
    await page.waitForTimeout(300);
    const visBottom = top + h;
    await expect.poll(() => gapBelow(page, "status-row", top, visBottom)).toBeGreaterThanOrEqual(4);
    console.log(`gap below the last row (${h}/${top}):`, await gapBelow(page, "status-row", top, visBottom));
    expect(await gapBelow(page, "input-line", top, visBottom)).not.toBeNull();

    // rows added while held: the new bottom row is in sight too
    stack.pushOutput("alpha", "\x1b[3B\r\nadded-1\r\nadded-2\r\nadded-status");
    await expect(page.getByTestId("terminal")).toContainText("added-status");
    await expect.poll(() => gapBelow(page, "added-status", top, visBottom)).toBeGreaterThanOrEqual(4);

    await setVv(page, null);
    await expect.poll(async () => Math.round((await page.getByTestId("phone-session-page").boundingBox())!.height)).toBe(844);
    await page.waitForTimeout(400);
    expect(sent()).toBe(before);
    expect(await page.getByTestId("terminal").evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test("phone keyboard: content shorter than the screen stays in sight (no scroll to empty rows)", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await expect.poll(() => stack.resizes.filter((r) => r.session === "alpha").length).toBeGreaterThan(0);
  stack.pushOutput("alpha", "short-1\r\nshort-2\r\n> \r\nshort-status\x1b[1A\r\x1b[2C");
  await expect(page.getByTestId("terminal")).toContainText("short-status");
  await setVv(page, 450, 40);
  await expect.poll(async () => Math.round((await page.getByTestId("phone-session-page").boundingBox())!.height)).toBe(450);
  await page.waitForTimeout(300);
  for (const t of ["short-1", "short-2", "short-status"]) {
    await expect.poll(() => gapBelow(page, t, 40, 490)).not.toBeNull();
  }
});
