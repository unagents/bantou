import { test as base, expect, type Page } from "@playwright/test";

import type { Seed } from "./mock/bantou";
import { MOCK_BUNDLE } from "./paths";
import { defaultSeed } from "./seed";
import { KEY_REFRESH_MIN_MS } from "../../ui/composables/refreshGate";

export const test = base.extend<{ seed: Seed; page: Page }>({
  seed: [defaultSeed, { option: true }],
  page: async ({ page, seed }, use) => {
    await page.addInitScript((s) => {
      (window as unknown as { __BANTOU_E2E_SEED__: Seed }).__BANTOU_E2E_SEED__ = s;
    }, seed);
    await page.addInitScript({ path: MOCK_BUNDLE });
    await use(page);
  },
});

export { expect };

export function sentMessages(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __BANTOU_MOCK__: { sent: { to: string; text: string }[] } }).__BANTOU_MOCK__.sent,
  );
}

/** Side menu row of a session. */
export const sideRow = (page: Page, name: string) =>
  page.locator(`[data-testid=side-row][data-name="${name}"]`);

/** Select a session in the side menu (the right pane shows only that one). */
export async function pickSession(page: Page, name: string) {
  await sideRow(page, name).click();
  await expect(page.locator(`section[aria-label="${name}"]`)).toBeVisible();
}

/**
 * Let the next pointer / key action read the session list again. The window reads it before an action at most once per
 * `KEY_REFRESH_MIN_MS` (pointer and key each: `useSessionRefresh`); a spec does not wait that long, it moves the page's
 * `Date.now` past it (the gate reads that clock). The shift adds up over the calls of a test.
 */
export async function openRefreshGate(page: Page) {
  await page.evaluate((ms) => {
    const w = window as unknown as { __E2E_NOW__?: () => number; __E2E_SKEW__?: number };
    if (!w.__E2E_NOW__) {
      const real = Date.now.bind(Date);
      w.__E2E_NOW__ = real;
      Date.now = () => real() + (w.__E2E_SKEW__ ?? 0);
    }
    w.__E2E_SKEW__ = (w.__E2E_SKEW__ ?? 0) + ms;
  }, KEY_REFRESH_MIN_MS);
}

/** A user action after a pause (a click on the title: it changes nothing): the list is read again before it. */
export async function act(page: Page) {
  await openRefreshGate(page);
  await page.locator("header h1").click();
}
