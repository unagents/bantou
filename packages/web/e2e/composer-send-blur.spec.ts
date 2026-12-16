// 送信の釦: web 版（touch）は、押したらすぐ blur（keyboard が閉じる）。空になったら 1 段（58px）に戻り、会話の末尾が見える。desktop 版（1440×900）は送った後もフォーカスが残る。
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const active = (page: import("@playwright/test").Page) => page.evaluate(() => document.activeElement?.tagName === "TEXTAREA");

const failSends = (page: import("@playwright/test").Page, on: () => boolean) =>
  page.route("**/graphql", (r) => (on() && (r.request().postData() ?? "").includes("sendMessage(") ? r.fulfill({ json: { data: { sendMessage: { result: "not_running" } } } }) : r.fallback()));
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
      const chooser = page.waitForEvent("filechooser");
      await page.getByTestId("composer-attach").tap();
      await (await chooser).setFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await send.tap();
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(await active(page)).toBe(false);
    });
    test("a failed send keeps the text, stays expanded and unfocused with a reason", async ({ page, stack }) => {
      const { input, field, send } = await open(page, stack);
      await failSends(page, () => true);
      await input.tap();
      await input.fill("keep");
      await send.tap();
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("keep");
      await expect(field).toHaveAttribute("data-expanded", "");
      await expect(page.getByTestId("composer-notice")).toBeVisible();
    });
    test("typing more after a failed send keeps it expanded and unfocused until sent", async ({ page, stack }) => {
      const { input, field, send } = await open(page, stack);
      let fail = true;
      await failSends(page, () => fail);
      await input.tap();
      await input.fill("one");
      await send.tap();
      await expect(page.getByTestId("composer-notice")).toBeVisible();
      await expect(input).toHaveValue("one");
      await input.tap();
      await input.pressSequentially(" two");
      await expect(input).toHaveValue("one two");
      await expect(field).toHaveAttribute("data-expanded", "");
      fail = false;
      await send.tap();
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("");
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(stack.sendMessageRequests.at(-1)).toMatchObject({ text: "one two" });
    });
    test("text + photo: expanded while the upload waits, one row after it is sent", async ({ page, stack }) => {
      putConversationSession(stack);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      await page.route("**/api/sessions/*/attachments", async (r) => {
        await gate;
        await r.fulfill({ json: { saved: ["/saved/p.png"], errors: [] } });
      });
      await page.goto(`/s/${CONV}`);
      const input = page.getByTestId("composer-input");
      const field = page.getByTestId("composer-field");
      await input.tap();
      await input.fill("with photo");
      const chooser = page.waitForEvent("filechooser");
      await page.getByTestId("composer-attach").tap();
      await (await chooser).setFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await page.getByTestId("composer-send").tap();
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("with photo");
      await expect(field).toHaveAttribute("data-expanded", "");
      release();
      await expect(input).toHaveValue("");
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(Math.round((await field.boundingBox())!.height)).toBe(58);
      expect(stack.sendMessageRequests.length).toBe(1);
    });
    test("sending while composing delivers the committed text once and returns to one row", async ({ page, stack, browserName }) => {
      test.skip(browserName === "webkit", "CDP is Chromium only");
      const { input, field, send } = await open(page, stack);
      await input.tap();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.insertText", { text: "あ" });
      await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
      await expect(input).toHaveValue("あにほん");
      await send.tap();
      await expect.poll(() => stack.sendMessageRequests.map((r) => r.text)).toEqual(["あにほん"]);
      await page.waitForTimeout(500);
      expect(stack.sendMessageRequests.length).toBe(1);
      await expect.poll(() => active(page)).toBe(false);
      await expect(input).toHaveValue("");
      await expect(field).not.toHaveAttribute("data-expanded", "");
    });
    test("after returning to one row the conversation's end is still visible", async ({ page, stack }) => {
      putConversationSession(stack);
      for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
      await page.goto(`/s/${CONV}`);
      const last = page.getByTestId("message-assistant").filter({ hasText: "行 29" });
      await expect(last).toBeVisible();
      const input = page.getByTestId("composer-input");
      await input.tap();
      await input.fill("a\nb\nc");
      await page.getByTestId("composer-send").tap();
      await expect(input).toHaveValue("");
      await expect(page.getByTestId("composer-field")).not.toHaveAttribute("data-expanded", "");
      const sc = page.getByTestId("conversation-scroller");
      await expect.poll(() => sc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(2);
      await expect(last).toBeInViewport();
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
