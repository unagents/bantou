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
