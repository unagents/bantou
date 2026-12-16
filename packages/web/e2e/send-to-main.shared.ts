// F1: the temp chat's "send to main" confirmation card and the mark on the message that lands in main. Shared by the phone (390) and PC (1440) specs.
import { expect, type Page } from "@playwright/test";
import type { Stack } from "./stack";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

const TEMP = `${CONV}#temp`;
const LONG = Array.from({ length: 40 }, (_, i) => `長い文の ${i} 行目`).join("\n");

function put(stack: Stack, text: string, askId = "stm-1") {
  putConversationSession(stack);
  stack.setTempChat(true);
  stack.setSendToMainFail(null);
  stack.setSendToMainQueued(false);
  stack.answerAskRequests.length = 0;
  stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の応答" } }];
  const body = { askId, type: "send_to_main", toolName: "send_to_main", input: { text }, description: "main の cap へ送る前の確認" };
  stack.conversations[TEMP]!.push({ kind: "ask", seq: 2, at: Date.now(), data: body });
  stack.conversationPendingAsks[TEMP] = [{ ...body, at: Date.now() }];
}

export function sendToMainTests(test: typeof import("./fixtures").test, shot: (page: Page, name: string) => Promise<void>) {
  const open = async (page: Page) => {
    await page.goto(`/s/${CONV}`);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
  };
  test.afterEach(({ stack }) => {
    stack.setTempChat(false);
    stack.setSendToMainFail(null);
    stack.setSendToMainQueued(false);
    delete stack.conversationPendingAsks[TEMP];
  });

  test("the card shows, send once, it changes and main gets a marked message", async ({ page, stack }) => {
    put(stack, "main へ\n2 行目");
    await open(page);
    const card = page.getByTestId("ask-send-to-main");
    await expect(card.getByTestId("ask-stm-title")).toHaveText("main に送りますか");
    await expect(card.getByTestId("ask-stm-text")).toHaveText("main へ\n2 行目");
    await expect(page.getByTestId("ask-always")).toHaveCount(0);
    for (const id of ["ask-stm-send", "ask-stm-cancel"]) expect((await card.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, "card");
    await card.getByTestId("ask-stm-send").dblclick();
    await expect(card.getByTestId("ask-stm-result")).toHaveText("main に送りました");
    await expect(card.getByTestId("ask-stm-send")).toHaveCount(0);
    expect(stack.answerAskRequests).toEqual([{ session: TEMP, askId: "stm-1", reply: { decision: "allow" } }]);
    expect(await noSideScroll(page)).toBe(true);
    await page.getByTestId("temp-back").click();
    const msg = page.getByTestId("conversation-session").getByTestId("message-user").filter({ hasText: "main へ" });
    await expect(msg.getByTestId("message-user-from")).toHaveText("一時チャットから");
    await expect(msg).not.toContainText("[一時チャットより]");
    await expect(msg).toContainText("2 行目");
    await shot(page, "main-mark");
  });

  test("cancel: nothing goes to main, and a reload does not bring the buttons back", async ({ page, stack }) => {
    put(stack, "やめる文");
    await open(page);
    const card = page.getByTestId("ask-send-to-main");
    await card.getByTestId("ask-stm-cancel").click();
    await expect(card.getByTestId("ask-stm-result")).toHaveText("送りませんでした");
    expect(stack.answerAskRequests).toEqual([{ session: TEMP, askId: "stm-1", reply: { decision: "deny" } }]);
    await page.reload();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("ask-send-to-main")).toHaveAttribute("data-state", "declined");
    await expect(page.getByTestId("ask-stm-send")).toHaveCount(0);
    await shot(page, "cancelled");
  });

  test("a long text scrolls inside the card and keeps its line breaks", async ({ page, stack }) => {
    put(stack, LONG);
    await open(page);
    const t = page.getByTestId("ask-send-to-main").getByTestId("ask-stm-text");
    await expect(t).toContainText("長い文の 39 行目");
    expect(await t.evaluate((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).whiteSpace)).toBe("pre-wrap");
    expect((await t.boundingBox())!.height).toBeLessThanOrEqual(170);
    await expect(page.getByTestId("ask-stm-send")).toBeInViewport();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, "long");
  });

  test("main stopped: the reason shows and the buttons do not return", async ({ page, stack }) => {
    put(stack, "届かない文");
    stack.setSendToMainFail("main が止まっている");
    await open(page);
    await page.getByTestId("ask-stm-send").click();
    await expect(page.getByTestId("ask-stm-result")).toHaveText("送れませんでした: main が止まっている");
    await expect(page.getByTestId("ask-stm-send")).toHaveCount(0);
    await shot(page, "failed");
  });

  test("main busy: the card says it is waiting in main's queue", async ({ page, stack }) => {
    put(stack, "待たせる文");
    stack.setSendToMainQueued(true);
    await open(page);
    await page.getByTestId("ask-stm-send").click();
    await expect(page.getByTestId("ask-send-to-main")).toHaveAttribute("data-state", "queued");
    await expect(page.getByTestId("ask-stm-result")).toHaveText("main の順番待ちに入れました");
    await expect(page.getByTestId("ask-stm-send")).toHaveCount(0);
    await shot(page, "queued");
  });
}
