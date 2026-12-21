// E3: the temp chat could not open: no silent return to main; the reason, "もう一度開く" / "戻る"; elapsed seconds; "やめる" after 20 s.
import { expect, type Page } from "@playwright/test";
import type { Stack } from "./stack";
import { CONV, openTempChat, putConversationSession } from "./conversation-session.shared";

const TEMP = `${CONV}#temp`;
function put(stack: Stack, err: string | null) {
  putConversationSession(stack);
  stack.setTempChat(true, err);
  stack.tempCalls.length = 0;
  stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
}
async function sendNow(page: Page) {
  const input = page.getByTestId("conversation-session").getByTestId("composer-input").filter({ visible: true });
  const send = page.getByTestId("composer-send").filter({ visible: true });
  if (await send.count()) await send.click();
  else await input.press("Enter");
}

export function tempOpenFailureTests(test: typeof import("./fixtures").test, go: (page: Page) => Promise<void>) {
  test.afterEach(({ stack }) => (stack.setTempChat(false), stack.setTempOpenDelay(0)));

  test("E3: 8 s then fails with a waiting send: stays in the temp frame, text back in the field, nothing to main; retry opens and does not auto-send; back returns with main untouched", async ({ page, stack }) => {
    put(stack, "claude の起動に失敗した（45 秒）");
    stack.setTempOpenDelay(8000);
    await go(page);
    const conv = page.getByTestId("conversation-session");
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("main の下書き");
    await openTempChat(page);
    // Type only once the temp chat is "opening": the composer switches from main to the temp draft then, and text typed
    // before the switch lands in main's draft (the temp field is empty, so the send button stays aria-disabled / Enter does nothing).
    await expect(conv.getByTestId("temp-opening")).toBeVisible();
    const input = conv.getByTestId("composer-input").filter({ visible: true });
    await input.fill("今どうなってる？");
    await sendNow(page);
    await expect(conv.getByTestId("composer-notice")).toContainText("開いたら送ります");
    await expect(conv.getByTestId("temp-opening-sec")).toBeVisible({ timeout: 7000 });
    await expect(conv.getByTestId("temp-open-failed")).toBeVisible({ timeout: 12000 });
    await expect(conv.getByTestId("temp-open-failed-reason")).toContainText("45 秒");
    await expect(page.getByTestId("temp-band")).toBeVisible();
    expect(page.url()).toMatch(/temp=1/);
    await expect(input).toHaveValue("今どうなってる？");
    await expect(conv.getByTestId("composer-notice").filter({ hasText: "開いたら送ります" })).toHaveCount(0);
    for (const id of ["temp-open-retry", "temp-open-back"]) expect(Math.round((await conv.getByTestId(id).boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    expect(stack.sendMessageRequests).toEqual([]);
    // retry succeeds: the waiting text is NOT sent by itself
    stack.setTempChat(true, null);
    stack.setTempOpenDelay(0);
    await conv.getByTestId("temp-open-retry").click();
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    await expect(input).toHaveValue("今どうなってる？");
    await page.waitForTimeout(500);
    expect(stack.sendMessageRequests).toEqual([]);
    await page.getByTestId("temp-back").click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect(input).toHaveValue("main の下書き");
    expect(stack.sendMessageRequests).toEqual([]);
  });

  test("E3: failure then 戻る: only 戻る goes back to main; main draft has no temp text", async ({ page, stack }) => {
    put(stack, "上限に達した");
    await go(page);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(conv.getByTestId("temp-open-failed")).toBeVisible();
    await expect(conv.getByTestId("temp-open-retry")).toHaveCount(0); // known reason: back only
    await expect(conv.getByTestId("composer-temp-failed")).toContainText("一時チャットが開いていないので送れません");
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("一時の文");
    await page.waitForTimeout(1500);
    await expect(conv.getByTestId("temp-open-failed")).toBeVisible();
    await conv.getByTestId("temp-open-back").click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("");
  });

  test("E3: 25 s: seconds, 時間がかかっています + やめる; やめる calls close and returns to main; the text stays in the temp field", async ({ page, stack }) => {
    test.setTimeout(60000);
    put(stack, null);
    stack.setTempOpenDelay(40000);
    await go(page);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("待つ文");
    await expect(conv.getByTestId("temp-opening-sec")).toContainText("秒", { timeout: 8000 });
    await expect(conv.getByTestId("temp-open-cancel")).toHaveCount(0);
    await expect(conv.getByTestId("temp-opening-slow")).toBeVisible({ timeout: 25000 });
    await page.screenshot({ path: test.info().outputPath("slow.png") });
    const c = conv.getByTestId("temp-open-cancel");
    expect(Math.round((await c.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await c.click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect.poll(() => stack.tempCalls).toContain(`close:${CONV}`);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("");
    expect(stack.sendMessageRequests).toEqual([]);
  });

  test("E4: a 600-character reason: 3 lines, 全文を見る opens all of it inside the screen, buttons still 44px+", async ({ page, stack }) => {
    const long = Array.from({ length: 60 }, (_, i) => `理由${i}の文です。`).join("") + "終わり";
    put(stack, long);
    await go(page);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    const reason = conv.getByTestId("temp-open-failed-reason");
    await expect(reason).toBeVisible();
    const before = (await reason.boundingBox())!.height;
    await conv.getByTestId("temp-open-failed-more").click();
    await expect(conv.getByTestId("temp-open-failed-more")).toHaveCount(0);
    const after = (await reason.boundingBox())!.height;
    expect(after).toBeGreaterThan(before + 10);
    await expect(reason).toContainText("終わり");
    const vp = page.viewportSize()!;
    for (const id of ["temp-open-retry", "temp-open-back"]) {
      const box = (await conv.getByTestId(id).boundingBox())!;
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    }
    await page.screenshot({ path: test.info().outputPath("long-reason.png") });
  });
}
