// PC（幅 1024・1440）: 横長なので切り替えが出る。既定は送信。「改行」の間だけ送信の釦が出る。
import { expect, test } from "./fixtures";
import { expectNoOverlap, openEnter } from "./enter-mode.shared";

for (const vp of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  test.describe(`PC ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp });
    test("toggle defaults to send; newline mode needs Ctrl+Enter or the send button", async ({ page, stack }) => {
      const { conv, input, toggle } = await openEnter(page, stack);
      const send = conv.getByTestId("composer-send");
      await expect(toggle).toHaveAttribute("data-mode", "send");
      await expect(toggle).toHaveAttribute("title", "Enter で送信・Shift+Enter で改行");
      await expect(send).toHaveCount(0);
      await expectNoOverlap(page, ["composer-attach", "composer-enter-mode", "composer-input"]);
      await input.click();
      await input.fill("x");
      await input.press("Enter");
      await expect(input).toHaveValue("");
      await toggle.click();
      await expect(toggle).toHaveAttribute("title", "Enter で改行・Cmd/Ctrl+Enter で送信");
      await expect(send).toBeVisible();
      const b = (await send.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(43);
      expect(b.height).toBeGreaterThanOrEqual(43);
      await expectNoOverlap(page, ["composer-attach", "composer-enter-mode", "composer-input", "composer-send"]);
      // 空では押せない
      await expect(send).toHaveAttribute("aria-disabled", "true");
      await send.click({ force: true });
      await expect(input).toHaveValue("");
      await input.fill("y");
      await input.press("Enter");
      expect(await input.inputValue()).toBe("y\n");
      await expect(send).not.toHaveAttribute("aria-disabled", "true");
      await send.click();
      await expect(input).toHaveValue("");
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA"); // focus を保つ
      await input.fill("z");
      await input.press("Control+Enter");
      await expect(input).toHaveValue("");
      await page.reload();
      await expect(toggle).toHaveAttribute("data-mode", "newline");
      await expect(send).toBeVisible();
      // 送信に戻すと消える
      await toggle.click();
      await expect(send).toHaveCount(0);
    });
  });
}

// 案内（placeholder）は今のモードに合わせる。どの幅でも、文が空の枠の高さは 56px のまま（案内が 2 行に折れない）。
test.describe("PC placeholder follows the mode; empty frame stays 56px", () => {
  test("placeholder text changes with the toggle", async ({ page, stack }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { input, toggle } = await openEnter(page, stack);
    await expect(toggle).toHaveAttribute("data-mode", "send");
    await expect(input).toHaveAttribute("placeholder", /Enter で送信、Shift\+Enter で改行/);
    await toggle.click();
    await expect(input).toHaveAttribute("placeholder", /Enter で改行、(Cmd|Ctrl)\+Enter で送信/);
    await toggle.click();
    await expect(input).toHaveAttribute("placeholder", /Enter で送信、Shift\+Enter で改行/);
  });
  for (const width of [1024, 1100, 1280, 1440]) {
    test(`empty frame is 56px at ${width} in both modes`, async ({ page, stack }) => {
      await page.setViewportSize({ width, height: 800 });
      const { toggle, field } = await openEnter(page, stack);
      for (let i = 0; i < 2; i++) {
        await page.waitForTimeout(300);
        const h = (await field.boundingBox())!.height;
        expect(h, `${width} mode ${await toggle.getAttribute("data-mode")}`).toBe(56);
        await toggle.click();
      }
    });
  }
});
