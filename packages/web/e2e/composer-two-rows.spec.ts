// Focused composer on touch devices: one text row + the icon row (2 rows); more text grows one line at a time; clearing returns to one line.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const box = async (l: Locator) => (await l.boundingBox())!;
async function open(page: Page, stack: Parameters<typeof putConversationSession>[0]) {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  const input = conv.getByTestId("composer-input");
  await expect(input).toBeVisible();
  return { input, field: conv.getByTestId("composer-field"), clip: conv.getByTestId("composer-attach"), send: conv.getByTestId("composer-send") };
}

for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 1180, height: 820 }]) {
  test.describe(`two rows ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true });
    test("focus: one text line + icon row; grows by one line; shrinks back", async ({ page, stack }) => {
      const { input, field, clip, send } = await open(page, stack);
      const f0 = (await box(field)).height;
      await input.click();
      await expect(field).toHaveAttribute("data-expanded", "");
      const rows: string[] = [];
      const i1 = await box(input);
      const c1 = await box(clip);
      const s1 = await box(send);
      const f1 = (await box(field)).height;
      rows.push(`1 line: field ${f0}->${f1} input ${i1.height} clip.y-input.bottom ${c1.y - (i1.y + i1.height)}`);
      expect(i1.height).toBeGreaterThanOrEqual(44);
      expect(i1.height).toBeLessThan(60);
      expect(c1.y).toBeGreaterThanOrEqual(i1.y + i1.height - 1);
      expect(Math.abs(c1.y - s1.y)).toBeLessThan(2);
      expect(f1).toBeLessThan(115);
      const lh = 24;
      const heights = [i1.height];
      for (const n of [2, 3]) {
        await page.keyboard.press("Shift+Enter").catch(() => {});
        await page.keyboard.type("x");
        const h = (await box(input)).height;
        heights.push(h);
        rows.push(`${n} lines: input ${h}`);
        expect(Math.abs(h - (i1.height + (n - 1) * lh))).toBeLessThan(3);
      }
      await input.fill("");
      await expect.poll(async () => Math.round((await box(input)).height)).toBe(Math.round(i1.height));
      console.log(`[rects ${vp.width}x${vp.height}] ${rows.join(" | ")}`);
    });
  });
}
