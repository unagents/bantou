// A-0109 (j): PC (1440, pointer: fine) keeps the interrupt button in the band; the composer has none.
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test("PC: interrupt in the band, not in the composer", async ({ page, stack }) => {
  putConversationSession(stack);
  stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation" }, { name: "alpha", state: "connected" }]);
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("status-bar")).toBeVisible();
  await expect(page.getByTestId("composer-interrupt")).toHaveCount(0);
  await expect(page.getByTestId("status-interrupt")).toHaveCount(0);
  stack.conversationPush(CONV, { kind: "status", state: "running" });
  await expect(page.getByTestId("status-bar").getByTestId("status-interrupt").filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId("composer-interrupt")).toHaveCount(0);
});
