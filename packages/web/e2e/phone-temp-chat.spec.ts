import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";
import { tempChatTests } from "./temp-chat.shared";

for (const [w, h] of [[390, 844], [320, 640], [820, 1180]] as const) {
  test.describe(`temp chat (${w}x${h})`, () => {
    test.use({ viewport: { width: w, height: h } });
    tempChatTests(test, async (page, name) => {
      await page.goto(`/s/${encodeURIComponent(name)}`);
      await expect(page.getByTestId("conversation-session")).toBeVisible();
    });
    test("the buttons fit in one row", async ({ page, stack }) => {
      putConversationSession(stack);
      stack.setTempChat(true);
      await page.goto(`/s/${CONV}`);
      const f = page.getByTestId("composer-field");
      await expect(page.getByTestId("composer-temp")).toBeVisible();
      const field = (await f.boundingBox())!;
      for (const id of ["composer-attach", "composer-temp", "composer-send", "composer-input"]) {
        const b = (await page.getByTestId(id).boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(field.x - 0.5);
        expect(b.x + b.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
      }
      expect((await page.getByTestId("composer-input").boundingBox())!.width).toBeGreaterThan(80);
    });
  });
}
