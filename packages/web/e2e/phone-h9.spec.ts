// H9: phone: the permission card's 許可 / 拒否 are 44px or more wide; a temp chat opened with nothing asked shows 待機 in the band.
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

test("phone permission card buttons >= 44px wide", async ({ page, stack }) => {
  putConversationSession(stack, true);
  await page.goto(`/s/${CONV}`);
  for (const id of ["ask-allow", "ask-deny"]) {
    const b = await page.getByTestId(id).filter({ visible: true }).first().boundingBox();
    expect(b!.width, id).toBeGreaterThanOrEqual(43.5);
    expect(b!.height, id).toBeGreaterThanOrEqual(43.5);
  }
  if (process.env.H9_SHOT) await page.screenshot({ path: `${process.env.H9_SHOT}/phone-ask.png` });
});

test("temp chat band shows 待機 right after opening", async ({ page, stack }) => {
  putConversationSession(stack);
  stack.setTempChat(true);
  stack.conversations[`${CONV}#temp`] = [];
  await page.goto(`/s/${CONV}`);
  await page.getByTestId("composer-temp").click();
  await expect(page.getByTestId("temp-back")).toBeVisible();
  await expect(page.getByTestId("status-work").filter({ visible: true })).toHaveText("待機");
  if (process.env.H9_SHOT) await page.screenshot({ path: `${process.env.H9_SHOT}/phone-temp-idle.png` });
  stack.setTempChat(false);
});
