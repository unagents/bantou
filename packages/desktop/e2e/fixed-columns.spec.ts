import type { Locator, Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";
import type { Seed } from "./mock/bantou";

/** More side-menu rows (and remotes of sess-00) than fit in the 1280x800 viewport. */
const MANY = 60;
const names = Array.from({ length: MANY }, (_, i) => `sess-${String(i).padStart(2, "0")}`);
const seed: Seed = { ...boardSeed, sessions: names };

test.use({ seed });

const docHeights = (page: Page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollHeight,
    client: document.documentElement.clientHeight,
    y: window.scrollY,
  }));

const top = async (loc: Locator) => (await loc.boundingBox())!.y;

/** sess-00 gets more remote rows than fit; it is opened after they are there, and its remote dialog is opened. */
async function openMany(page: Page) {
  await page.goto("/");
  await page.evaluate((n) => {
    (window as unknown as { __BANTOU_MOCK__: { centerRemotes: unknown[] } }).__BANTOU_MOCK__.centerRemotes = Array.from({ length: n }, (_, i) => ({
      remote_id: `c-many-${i}`,
      session: "sess-00",
      owners: ["sess-00"],
      server: `many-server-${i}`,
      state: "stopped",
      createdAt: "2026-10-29T00:57:00.000Z",
      finishedAt: "2026-10-29T01:10:00.000Z",
    }));
  }, MANY);
  await pickSession(page, "sess-01");
  await pickSession(page, "sess-00");
  await page.getByTestId("session-remote-open").click();
  await expect(page.getByTestId("remote-dialog-body").getByText("many-server-59")).toHaveCount(1);
}

// by css: the open dialog hides the rest from the accessibility tree
const side = (page: Page) => page.locator('nav[aria-label="セッション一覧"]');

test("the page itself does not scroll; side menu and the remote dialog scroll on their own", async ({ page }) => {
  await openMany(page);
  const list = page.getByTestId("remote-dialog-body");

  // the content exceeds the screen, but the document does not grow with it
  const h = await docHeights(page);
  expect(h.scroll).toBeLessThanOrEqual(h.client);
  const dims = (l: Locator) => l.evaluate((e) => ({ s: e.scrollHeight, c: e.clientHeight }));
  const sd = await dims(side(page));
  const md = await dims(list);
  expect(sd.s).toBeGreaterThan(sd.c);
  expect(md.s).toBeGreaterThan(md.c);

  const header = page.locator('header[data-tauri-drag-region="deep"]');
  const headerTop = await top(header);
  const sideTop = await top(side(page));
  const rightTop = await top(page.getByTestId("right-col"));

  // the remote list scrolls alone
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight));
  expect(await list.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  expect(await side(page).evaluate((e) => e.scrollTop)).toBe(0);

  // side menu scrolls alone (the dialog closed)
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await side(page).evaluate((e) => (e.scrollTop = e.scrollHeight));
  expect(await side(page).evaluate((e) => e.scrollTop)).toBeGreaterThan(0);

  // nothing else moved: document, header, side menu frame, right column
  expect((await docHeights(page)).y).toBe(0);
  expect(await top(header)).toBe(headerTop);
  expect(await top(side(page))).toBe(sideTop);
  expect(await top(page.getByTestId("right-col"))).toBe(rightTop);
  const h2 = await docHeights(page);
  expect(h2.scroll).toBeLessThanOrEqual(h2.client);
});

test("two columns: no middle column between the side menu and the terminal", async ({ page }) => {
  await openMany(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("middle-col")).toHaveCount(0);
  const s = (await side(page).boundingBox())!;
  const r = (await page.getByTestId("right-col").boundingBox())!;
  // only the divider (a few px) between them
  expect(r.x - (s.x + s.width)).toBeLessThanOrEqual(8);
});
