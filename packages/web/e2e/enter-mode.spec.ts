// 横長の web 版: Enter の動きの切り替え（iPad 横・スマホ横。縦長では出ない）。
import { expect, test } from "./fixtures";
import { expectNoOverlap, openEnter } from "./enter-mode.shared";

const IDS = ["composer-attach", "composer-enter-mode", "composer-input", "composer-send"];
const val = (l: import("@playwright/test").Locator) => l.inputValue();

for (const vp of [{ width: 1180, height: 820 }, { width: 844, height: 390 }]) {
  test.describe(`landscape ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true });
    test("toggle, keys, persistence, rotation, focus, layout", async ({ page, stack }) => {
      const { input, toggle } = await openEnter(page, stack);
      await expect(toggle).toBeVisible();
      // touch の既定 = 改行
      await expect(toggle).toHaveAttribute("data-mode", "newline");
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(toggle).toContainText("改行");
      await input.click();
      await expectNoOverlap(page, IDS);
      await input.fill("a");
      await input.press("Enter");
      expect(await val(input)).toBe("a\n"); // 改行
      // 切り替えても文・フォーカスは変わらない
      await toggle.click();
      await expect(toggle).toHaveAttribute("data-mode", "send");
      await expect(toggle).toContainText("送信");
      expect(await val(input)).toBe("a\n");
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");
      await expectNoOverlap(page, IDS);
      await input.press("Shift+Enter");
      expect(await val(input)).toBe("a\n\n");
      await input.press("Enter");
      await expect(input).toHaveValue("");
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA"); // Enter で送ると focus が残る
      // 変換中の Enter は送らない
      await input.fill("にほん");
      await input.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent("compositionstart"));
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
      });
      expect(await val(input)).toBe("にほん");
      await input.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent("compositionend"));
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      });
      expect(await val(input)).toBe("にほん");
      // 読み直しの後も残る
      await page.reload();
      await expect(toggle).toHaveAttribute("data-mode", "send");
      // 回転（横 → 縦 → 横）
      await page.setViewportSize({ width: vp.height, height: vp.width });
      await expect(toggle).toHaveCount(0);
      await page.setViewportSize(vp);
      await expect(toggle).toHaveAttribute("data-mode", "send");
      // 改行モード: Enter は改行、Ctrl+Enter で送る
      await toggle.click();
      await input.click();
      await input.fill("b");
      await input.press("Enter");
      expect(await val(input)).toBe("b\n");
      await input.press("Control+Enter");
      await expect(input).toHaveValue("");
    });
    test("keyboard-sized height shrink keeps the toggle", async ({ page, stack }) => {
      const { toggle } = await openEnter(page, stack);
      await page.setViewportSize({ width: vp.width, height: 200 });
      await expect(toggle).toBeVisible();
    });
  });
}

for (const vp of [{ width: 820, height: 1180 }, { width: 390, height: 844 }]) {
  test.describe(`portrait ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true });
    test("no toggle; Enter still a newline; keyboard-sized shrink does not show it", async ({ page, stack }) => {
      const { input, toggle } = await openEnter(page, stack);
      await expect(toggle).toHaveCount(0);
      await page.setViewportSize({ width: vp.width, height: 300 });
      await expect(toggle).toHaveCount(0);
      await page.setViewportSize(vp);
      await input.click();
      await input.fill("a");
      await input.press("Enter");
      expect(await input.inputValue()).toBe("a\n");
    });
  });
}
