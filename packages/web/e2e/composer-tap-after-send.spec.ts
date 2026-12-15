// 送った直後（入力欄は空でフォーカスが残る）に、会話の中の物を 1 回 tap して効く（blur で枠が縮んで click が外れない）。touch の project の tap。
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
const ATT = [{ id: "20261215-010101-01.png", name: "image", mimeType: "image/png" }];

for (const vp of [{ width: 390, height: 844 }, { width: 1180, height: 820 }]) {
  test.describe(`tap after send ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });
    test("one tap on a photo (middle, top, bottom edge), a tool line and the notice row works while the empty composer keeps focus", async ({ page, stack }) => {
      putConversationSession(stack);
      await page.route(`**/api/sessions/${CONV}/attachments/*`, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
      await page.goto(`/s/${CONV}`);
      const conv = page.getByTestId("conversation-session");
      stack.conversationPush(CONV, { kind: "user_message", text: "写真つき", attachments: ATT, from: { kind: "web", id: "w" }, queued: false });
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:a_new", text: "a_new: x" });
      for (const n of ["b_new", "c_new", "d_new", "e_new"]) stack.conversationPush(CONV, { kind: "notice", level: "info", code: `system:${n}`, text: `${n}: y` });
      stack.conversationPush(CONV, { kind: "tool_call", toolUseId: "tx1", name: "Bash", input: { command: "ls", description: "一覧" } });
      stack.conversationPush(CONV, { kind: "tool_result", toolUseId: "tx1", content: "a", isError: false });
      const photo = conv.getByTestId("message-user-image").first();
      const tool = conv.getByTestId("tool-run-line").first();
      const group = conv.getByTestId("notice-group-line").first();
      await expect(photo).toBeVisible();
      await expect(tool).toBeVisible();
      await expect(group).toBeVisible();
      const input = page.getByTestId("composer-input");
      const big = page.getByTestId("message-user-image-big");
      const sendAndKeepFocus = async () => {
        await input.tap();
        await input.fill("x");
        await page.getByTestId("composer-send").tap();
        await expect(input).toHaveValue("");
        await expect(input).toBeFocused();
      };
      for (const position of [undefined, { x: 8, y: 8 }, { x: 8, y: (await photo.boundingBox())!.height - 6 }]) {
        await sendAndKeepFocus();
        await photo.tap({ position });
        await expect(big).toBeVisible();
        await big.tap();
        await expect(big).toHaveCount(0);
      }
      await sendAndKeepFocus();
      const open0 = await tool.getAttribute("aria-expanded");
      await tool.tap();
      await expect(tool).not.toHaveAttribute("aria-expanded", open0 ?? "");
      await sendAndKeepFocus();
      const g0 = await group.getAttribute("aria-expanded");
      await group.tap();
      await expect(group).not.toHaveAttribute("aria-expanded", g0 ?? "");
    });
  });
}
