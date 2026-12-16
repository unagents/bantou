// desktop 版（PC）: Enter で送った後もフォーカスが残る。
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

test("PC: Enter sends and focus stays", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.fill("hi");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA")).toBe(true);
});
