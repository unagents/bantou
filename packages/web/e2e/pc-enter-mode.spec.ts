// PC 1440x900: 横長なので切り替えが出る。既定は送信。
import { expect, test } from "./fixtures";
import { expectNoOverlap, openEnter } from "./enter-mode.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test("PC: toggle defaults to send; newline mode needs Ctrl+Enter", async ({ page, stack }) => {
  const { input, toggle } = await openEnter(page, stack);
  await expect(toggle).toHaveAttribute("data-mode", "send");
  await expectNoOverlap(page, ["composer-attach", "composer-enter-mode", "composer-input"]);
  await input.click();
  await input.fill("x");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await toggle.click();
  await input.fill("y");
  await input.press("Enter");
  expect(await input.inputValue()).toBe("y\n");
  await input.press("Control+Enter");
  await expect(input).toHaveValue("");
  await page.reload();
  await expect(toggle).toHaveAttribute("data-mode", "newline");
});
