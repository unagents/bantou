// 送信の釦: web 版（touch）は、押したらすぐ blur（keyboard が閉じる）。空になったら 1 段（58px）に戻り、会話の末尾が見える。desktop 版（1440×900）は送った後もフォーカスが残る。
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const active = (page: import("@playwright/test").Page) => page.evaluate(() => document.activeElement?.tagName === "TEXTAREA");

for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 1180, height: 820 }]) {
  test.describe(`send blur ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });
    async function open(page: import("@playwright/test").Page, stack: Parameters<typeof putConversationSession>[0]) {
      putConversationSession(stack);
      await page.route("**/api/sessions/*/attachments", (r) => r.fulfill({ json: { saved: ["/saved/p.png"], errors: [] } }));
      await page.goto(`/s/${CONV}`);
      const input = page.getByTestId("composer-input");
      await expect(input).toBeVisible();
      return { input, field: page.getByTestId("composer-field"), send: page.getByTestId("composer-send") };
    }
    test("text: blur at once, back to one row, tail stays visible", async ({ page, stack }) => {
      const { input, field, send } = await open(page, stack);
      await input.tap();
      await input.fill("hello");
      await expect(field).toHaveAttribute("data-expanded", "");
      await send.tap();
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("");
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(Math.round((await field.boundingBox())!.height)).toBe(58);
      const sc = page.getByTestId("conversation-scroller");
      await expect.poll(() => sc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(2);
    });
    test("a disabled send does nothing and keeps focus", async ({ page, stack }) => {
      const { input, send } = await open(page, stack);
      await input.tap();
      await send.tap({ force: true });
      expect(await active(page)).toBe(true);
    });
    test("photo only returns to one row", async ({ page, stack }) => {
      const { field, send } = await open(page, stack);
      await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await send.tap();
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(await active(page)).toBe(false);
    });
    test("a failed send keeps the text, stays expanded and unfocused with a reason", async ({ page, stack }) => {
      const { input, field, send } = await open(page, stack);
      await page.route(`**/api/sessions/${CONV}/messages`, (r) => r.fulfill({ status: 500, json: { error: "boom" } }));
      await input.tap();
      await input.fill("keep");
      await send.tap();
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("keep");
      await expect(field).toHaveAttribute("data-expanded", "");
      await expect(page.getByTestId("composer-notice")).toBeVisible();
    });
  });
}
test.describe("send keeps focus on desktop 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("Enter sends and focus stays", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    const input = page.getByTestId("composer-input");
    await input.click();
    await input.fill("hi");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    expect(await active(page)).toBe(true);
  });
});
