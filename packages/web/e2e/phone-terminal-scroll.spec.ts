import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Phone width, touch: a finger dragged up and down over the terminal scrolls its history (scrollback), also while the TUI
// has turned on mouse reports. Touches go through CDP (Input.dispatchTouchEvent), as a real finger would.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const rows = (page: Page) => page.locator('[data-testid="terminal"] .xterm-rows');
const firstRow = (page: Page) => rows(page).locator("> div").first();

async function drag(page: Page, fromY: number, toY: number) {
  const box = (await page.getByTestId("terminal").boundingBox())!;
  const x = box.x + box.width / 2;
  const y0 = box.y + box.height * fromY;
  const y1 = box.y + box.height * toY;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / steps }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

async function fill(page: Page, stack: { pushOutput(s: string, d: string): void }, prefix = "") {
  await page.goto("/s/alpha");
  const lines = Array.from({ length: 200 }, (_, i) => `line-${String(i).padStart(3, "0")}`).join("\r\n");
  stack.pushOutput("alpha", prefix + lines);
  await expect(rows(page)).toContainText("line-199");
  await expect(firstRow(page)).not.toContainText("line-000");
}

for (const mode of ["plain", "mouse-reports"] as const) {
  test(`finger drag scrolls the terminal history (${mode})`, async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    // ?1000h / ?1006h: what a TUI sends to get mouse reports (claude's TUI may turn them on)
    await fill(page, stack, mode === "mouse-reports" ? "\x1b[?1000h\x1b[?1002h\x1b[?1006h" : "");
    const bottom = (await firstRow(page).textContent()) ?? "";
    const reports = () => stack.inputs.filter((i) => i.data.includes("\x1b[<") || i.data.includes("\x1b[M")).length;
    // the content follows the finger (as any phone page): a finger moving down brings older lines into view
    for (let i = 0; i < 3; i++) await drag(page, 0.2, 0.9);
    await expect.poll(async () => (await firstRow(page).textContent()) ?? "").not.toBe(bottom);
    const older = (await firstRow(page).textContent()) ?? "";
    expect(older < bottom).toBe(true);
    // the drags did not go to the TUI as mouse reports
    expect(reports()).toBe(0);
    // and back down to the newest
    for (let i = 0; i < 10; i++) await drag(page, 0.9, 0.1);
    await expect.poll(async () => (await firstRow(page).textContent()) ?? "").toBe(bottom);
  });
}

test("a touch taken as sideways does not turn into a history scroll", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await fill(page, stack);
  const bottom = (await firstRow(page).textContent()) ?? "";
  const box = (await page.getByTestId("terminal").boundingBox())!;
  const x0 = box.x + 40;
  const y0 = box.y + box.height * 0.3;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
  // sideways first (past the slop), then mostly down
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + 30, y: y0 + 2 }] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + 35, y: y0 + 30 * i }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(200);
  expect((await firstRow(page).textContent()) ?? "").toBe(bottom);
});
