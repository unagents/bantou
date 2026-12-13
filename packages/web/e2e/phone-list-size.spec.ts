import { test, expect } from "./fixtures";

// Phone width: the session list's rows are large enough to read and press (row >= 72px, name >= 18px, the press
// target >= 44px), and a long name stays inside its row. Measured at 390x844; the counts are logged for the record.
test.use({ viewport: { width: 390, height: 844 } });

test("phone list: rows are large, a long name stays in its row", async ({ page, stack }) => {
  const names = Array.from({ length: 20 }, (_, i) => `session-${String(i).padStart(2, "0")}`);
  names[0] = "a-very-long-session-name-that-does-not-fit-in-one-phone-row-at-all";
  stack.setSessions(names);
  await page.goto("/");
  await expect(page.getByTestId("side-row")).toHaveCount(names.length);

  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="side-row"]')];
    const list = document.querySelector<HTMLElement>('[data-testid="session-list-page"]')!.getBoundingClientRect();
    const r0 = rows[0]!.getBoundingClientRect();
    const name = rows[0]!.querySelector<HTMLElement>('[data-testid="side-row-name"]')!;
    const nr = name.getBoundingClientRect();
    const link = rows[0]!.querySelector<HTMLElement>('[data-testid="side-link"]')!.getBoundingClientRect();
    const visible = rows.filter((r) => r.getBoundingClientRect().bottom <= list.bottom + 0.5).length;
    return {
      rowHeight: r0.height,
      linkHeight: link.height,
      nameFont: parseFloat(getComputedStyle(name).fontSize),
      nameRight: nr.right,
      rowRight: r0.right,
      visible,
      addHeight: document.querySelector('[data-testid="open-add-session"]')!.getBoundingClientRect().height,
    };
  });
  console.log(`phone list 390x844: ${JSON.stringify(m)}`);
  expect(m.rowHeight).toBeGreaterThanOrEqual(72);
  expect(m.linkHeight).toBeGreaterThanOrEqual(44);
  expect(m.nameFont).toBeGreaterThanOrEqual(18);
  expect(m.addHeight).toBeGreaterThanOrEqual(44);
  expect(m.nameRight).toBeLessThanOrEqual(m.rowRight + 0.5);
  expect(m.visible).toBeLessThanOrEqual(10);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
