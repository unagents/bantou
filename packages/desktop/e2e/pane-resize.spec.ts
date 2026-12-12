import type { Locator, Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

// Keep in step with packages/ui/composables/usePaneWidths.ts
// Two columns: side menu | terminal (right). One divider; the middle column is gone.
const MIN = { side: 160, right: 320 };
const DEFAULT = { side: 240, middle: 420 };
const KEY = "bantou.paneWidths";
// The changes panel is a fixed 240px. Width-mutation tests use a row wide enough for the dragged values.
const WIDE = { width: 1600, height: 800 } as const;

type Mock = { resizes: { session: string; cols: number; rows: number }[] };
const resizes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.resizes.map((r) => ({ ...r })));

const side = (page: Page) => page.getByRole("navigation", { name: "セッション一覧" });
const right = (page: Page) => page.getByTestId("right-col");
const sep = (page: Page) => page.getByRole("separator");
const width = async (l: Locator) => Math.round((await l.boundingBox())!.width);

async function open(page: Page) {
  await page.goto("/");
  await pickSession(page, "careery");
  await expect(page.getByTestId("terminal")).toBeVisible();
}

/** Drag a divider by dx px in `steps` moves. */
async function drag(page: Page, handle: Locator, dx: number, steps = 10) {
  const b = (await handle.boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps });
  await page.mouse.up();
}

const stored = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null"), KEY);

test("default layout: one divider between the side menu and the terminal, with aria values", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("middle-col")).toHaveCount(0);
  await expect(sep(page)).toHaveCount(1);
  expect(await width(side(page))).toBe(DEFAULT.side);
  const changes = page.getByTestId("changes-panel");
  expect(await width(changes)).toBe(240);
  const rowBox = (await page.getByTestId("pane-row").boundingBox())!;
  const changesBox = (await changes.boundingBox())!;
  expect(Math.abs(changesBox.x + changesBox.width - (rowBox.x + rowBox.width))).toBeLessThanOrEqual(1);
  const rightBox = (await right(page).boundingBox())!;
  expect(changesBox.x).toBeGreaterThanOrEqual(rightBox.x + rightBox.width - 1);
  const s0 = sep(page);
  await expect(s0).toHaveAttribute("aria-orientation", "vertical");
  await expect(s0).toHaveAttribute("aria-valuenow", String(DEFAULT.side));
  await expect(s0).toHaveAttribute("aria-valuemin", String(MIN.side));
  expect(await s0.evaluate((e) => getComputedStyle(e).cursor)).toBe("col-resize");
});

test("dragging the divider changes the side menu and the terminal only", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await open(page);
  const rightBefore = await width(right(page));
  const changesBefore = await width(page.getByTestId("changes-panel"));

  await drag(page, sep(page), 60);
  expect(await width(side(page))).toBe(DEFAULT.side + 60);
  expect(await width(right(page))).toBe(rightBefore - 60);
  expect(await width(page.getByTestId("changes-panel"))).toBe(changesBefore);

  await drag(page, sep(page), -50);
  expect(await width(side(page))).toBe(DEFAULT.side + 10);
  expect(await width(right(page))).toBe(rightBefore - 10);
});

test("a drag does not select text, and the divider shows itself while dragging", async ({ page }) => {
  await open(page);
  const h = sep(page);
  const b = (await h.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 100);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + 100, { steps: 5 });
  await expect(h).toHaveAttribute("data-dragging", "true");
  expect(await page.evaluate(() => document.documentElement.classList.contains("pane-resizing"))).toBe(true);
  await page.mouse.move(b.x + 80, b.y + 300, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toBe("");
  await expect(h).not.toHaveAttribute("data-dragging", "true");
  expect(await page.evaluate(() => document.documentElement.classList.contains("pane-resizing"))).toBe(false);
});

test("a drag that leaves the window or crosses the terminal keeps following the pointer", async ({ page }) => {
  await open(page);
  const h = sep(page);
  const b = (await h.boundingBox())!;
  const y = b.y + 200;
  await page.mouse.move(b.x + 3, y);
  await page.mouse.down();
  // over the terminal, then far outside the window on the right, then back
  await page.mouse.move(b.x + 300, y, { steps: 5 });
  await page.mouse.move(2000, y, { steps: 5 });
  await page.mouse.move(b.x + 3 + 30, y, { steps: 5 });
  await page.mouse.up();
  expect(await width(side(page))).toBe(DEFAULT.side + 30);
});

test("widths never go below the minimum", async ({ page }) => {
  await open(page);
  await drag(page, sep(page), -1000);
  expect(await width(side(page))).toBe(MIN.side);
  // push to the right: the terminal keeps its minimum
  await drag(page, sep(page), 3000);
  expect(await width(right(page))).toBe(MIN.right);
  expect(await width(side(page))).toBeGreaterThanOrEqual(MIN.side);
});

test("a narrow window keeps the minimums (the row scrolls sideways) and the stored width comes back when widened", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await open(page);
  await drag(page, sep(page), 100);
  await page.setViewportSize({ width: 600, height: 800 });
  await expect.poll(() => width(right(page))).toBeGreaterThanOrEqual(MIN.right);
  expect(await width(side(page))).toBeGreaterThanOrEqual(MIN.side);
  const scroll = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="pane-row"]')!;
    const doc = document.documentElement;
    return { rowS: row.scrollWidth, rowC: row.clientWidth, docS: doc.scrollWidth, docC: doc.clientWidth };
  });
  expect(scroll.rowS, "pane row scrolls sideways").toBeGreaterThan(scroll.rowC);
  expect(scroll.docS, "document does not scroll").toBeLessThanOrEqual(scroll.docC);
  expect(await width(page.getByTestId("changes-panel"))).toBe(240);
  await page.setViewportSize(WIDE);
  await expect.poll(() => width(side(page))).toBe(DEFAULT.side + 100);
});

test("widths are saved and restored after a reload", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await open(page);
  await drag(page, sep(page), 40);
  // the stored middle width is kept as it was (no middle column to change it)
  expect(await stored(page)).toEqual({ v: 1, side: DEFAULT.side + 40, middle: DEFAULT.middle });
  await page.reload();
  await pickSession(page, "careery");
  expect(await width(side(page))).toBe(DEFAULT.side + 40);
});

test("broken stored data falls back to the default", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, '{"v":1,"side":"x","middle":null}'), KEY);
  await open(page);
  expect(await width(side(page))).toBe(DEFAULT.side);
});

test("a large stored middle width does not squeeze the two columns", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ v: 1, side: 240, middle: 5000 })), KEY);
  await open(page);
  expect(await width(side(page))).toBe(DEFAULT.side);
  await expect(sep(page)).toHaveAttribute("aria-valuenow", String(DEFAULT.side));
  // the terminal takes the rest of the row (row - side - divider - changes panel), not less
  const row = await width(page.getByTestId("pane-row"));
  expect(Math.abs((await width(right(page))) - (row - DEFAULT.side - 6 - 240))).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("double click resets the divider to the default and saves it", async ({ page }) => {
  await open(page);
  await drag(page, sep(page), 80);
  await sep(page).dblclick();
  expect(await width(side(page))).toBe(DEFAULT.side);
  expect((await stored(page)).side).toBe(DEFAULT.side);
});

test("keyboard: arrows, shift, Home, End on the focused divider", async ({ page }) => {
  await open(page);
  const s0 = sep(page);
  await s0.focus();
  await page.keyboard.press("ArrowRight");
  expect(await width(side(page))).toBe(DEFAULT.side + 16);
  await expect(s0).toHaveAttribute("aria-valuenow", String(DEFAULT.side + 16));
  await page.keyboard.press("Shift+ArrowLeft");
  expect(await width(side(page))).toBe(DEFAULT.side + 16 - 64);
  await page.keyboard.press("Home");
  expect(await width(side(page))).toBe(MIN.side);
  await page.keyboard.press("End");
  expect(await width(right(page))).toBe(MIN.right);
  expect((await stored(page)).side).toBe(await width(side(page)));
});

test("terminal follows the width: fit runs and one resize reaches the center, not one per pointer move", async ({ page }) => {
  await open(page);
  await expect.poll(async () => (await resizes(page)).length).toBeGreaterThan(0);
  const before = await resizes(page);
  const last0 = before.at(-1)!;
  const n0 = before.length;

  // 60 moves, 200px narrower terminal
  await drag(page, sep(page), 200, 60);
  await expect.poll(async () => (await resizes(page)).at(-1)!.cols).toBeLessThan(last0.cols);
  const after = await resizes(page);
  expect(after.at(-1)!.session).toBe("careery");
  expect(after.length - n0).toBeLessThan(15); // debounced (100 ms), far fewer than the 60 moves

  // and back: wider again
  const narrow = after.at(-1)!.cols;
  await drag(page, sep(page), -200, 60);
  await expect.poll(async () => (await resizes(page)).at(-1)!.cols).toBeGreaterThan(narrow);
});
