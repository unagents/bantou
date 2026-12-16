// E1: the temporary chat (sub cap). Shared by the phone / iPad / PC specs: the fake center gets `temp-chat-v1`.
import { expect, type Page } from "@playwright/test";
import type { Stack } from "./stack";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

const TEMP = `${CONV}#temp`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

function putTemp(stack: Stack, on = true, err: string | null = null) {
  putConversationSession(stack);
  stack.setTempChat(on, err);
  stack.tempCalls.length = 0;
  stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
}

/** `go` opens the session page (phone: /s/<name>, PC: the board with the session). */
export function tempChatTests(test: typeof import("./fixtures").test, go: (page: Page, name: string, query?: string) => Promise<void>) {
  test.afterEach(({ stack }) => stack.setTempChat(false));

  test("open, send, back: a different frame; main's draft stays", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const btn = conv.getByTestId("composer-temp");
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(Math.round(box.width)).toBe(44);
    expect(Math.round(box.height)).toBe(44);
    await expect(btn).toHaveAttribute("aria-label", "一時チャットを開く");
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("main の下書き");
    await btn.click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("temp-band")).toContainText("戻ると消えます。変える操作はしません");
    expect(page).toHaveURL(/temp=1/);
    expect(stack.tempCalls).toEqual([`open:${CONV}`]);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    await expect(conv.getByTestId("composer-temp").filter({ visible: true })).toHaveCount(0);
    await expect(conv.getByTestId("status-permission").filter({ visible: true })).toHaveCount(0);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("");
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("一時の質問");
    const send = page.getByTestId("composer-send").filter({ visible: true });
    if (await send.count()) await send.click();
    else await conv.getByTestId("composer-input").filter({ visible: true }).press("Enter");
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: TEMP, text: "一時の質問" }]);
    expect(await noSideScroll(page)).toBe(true);
    const back = page.getByTestId("temp-back");
    expect(Math.round((await back.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await back.click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    expect(page).not.toHaveURL(/temp=1/);
    await expect.poll(() => stack.tempCalls).toEqual([`open:${CONV}`, `close:${CONV}`]);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("main の下書き");
  });

  test("back from the temp chat: main's scroll, ask and a message that arrived meanwhile are there; no more open streams than on main alone", async ({ page, stack }) => {
    putTemp(stack);
    const at = Date.now();
    for (let i = 0; i < 40; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 10 + i, at, data: { messageId: `m${i + 9}`, index: 0, block: "text", text: `行 ${i} `.repeat(30) } });
    const open = new Set<unknown>();
    page.on("request", (r) => { if (r.method() === "POST" && (r.postData() ?? "").includes("subscription ")) open.add(r); });
    page.on("requestfinished", (r) => open.delete(r));
    page.on("requestfailed", (r) => open.delete(r));
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("message-assistant").first()).toBeVisible();
    await page.waitForTimeout(800);
    const mainOnly = open.size;
    const scroller = conv.getByTestId("conversation-scroller").filter({ visible: true });
    await scroller.evaluate((el) => { el.scrollTop = 300; });
    await page.waitForTimeout(300);
    const before = await scroller.evaluate((el) => el.scrollTop);
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("main の下書き");
    await conv.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await page.waitForTimeout(800);
    const inTemp = open.size;
    console.log(`E2E_NUMS mainOnly=${mainOnly} inTemp=${inTemp}`);
    expect(inTemp).toBeLessThanOrEqual(mainOnly);
    stack.conversationPush(CONV, { kind: "assistant_block", messageId: "late", index: 0, block: "text", text: "一時チャットの間に届いた発言" });
    await page.getByTestId("temp-back").click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("main の下書き");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const after = await scroller.evaluate((el) => el.scrollTop);
    console.log(`E2E_NUMS mainOnly=${mainOnly} scrollBefore=${before} scrollAfter=${after}`);
    expect(after).toBeGreaterThanOrEqual(before - 40); // 末尾に居たので、戻ってから届いた分だけ下へ付いて行く
    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時チャットの間に届いた発言" })).toBeVisible();
  });

  test("back from the temp chat: main's open permission ask is still there and can be answered", async ({ page, stack }) => {
    putTemp(stack);
    putConversationSession(stack, true);
    stack.setTempChat(true);
    stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の応答" } }];
    stack.answerAskRequests.length = 0;
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("ask-permission")).toBeVisible();
    await conv.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await page.getByTestId("temp-back").click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    const ask = conv.getByTestId("ask-permission");
    await expect(ask).toBeVisible();
    await ask.getByTestId("ask-allow").click();
    await expect.poll(() => stack.answerAskRequests.map((r) => ({ session: r.session, askId: r.askId }))).toEqual([{ session: CONV, askId: "ask-1" }]);
  });

  test("a photo attached to main while the upload is in flight survives going to the temp chat and back, and can be sent", async ({ page, stack }) => {
    putTemp(stack);
    await page.addInitScript(() => {
      HTMLInputElement.prototype.click = function () {};
    });
    await page.route("**/api/sessions/*/attachments", async (r) => {
      await new Promise((res) => setTimeout(res, 1500));
      await r.fulfill({ json: { saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "p.png" }] } });
    });
    stack.sendMessageRequests.length = 0;
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await conv.getByTestId("composer-attach").filter({ visible: true }).click();
    await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: PNG });
    await conv.getByTestId("composer-temp").filter({ visible: true }).click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await page.waitForTimeout(1800);
    await page.getByTestId("temp-back").click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect(conv.getByTestId("composer-attachment").filter({ visible: true })).toHaveCount(1);
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("写真つき");
    const send = page.getByTestId("composer-send").filter({ visible: true });
    if (await send.count()) await send.click();
    else await conv.getByTestId("composer-input").filter({ visible: true }).press("Enter");
    await expect.poll(() => stack.sendMessageRequests.map((r) => r.session)).toEqual([CONV]);
    expect(stack.sendMessageAttachments.at(-1)).toEqual(["p.png"]);
    await expect(conv.getByTestId("composer-attachment")).toHaveCount(0);
  });

  test("the device back closes it; a reload opens it again without closing", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect.poll(() => stack.tempCalls).toEqual([`open:${CONV}`, `open:${CONV}`]);
    await page.goBack();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect.poll(() => stack.tempCalls.at(-1)).toBe(`close:${CONV}`);
  });

  test("a failure shows the reason and stays on main", async ({ page, stack }) => {
    putTemp(stack, true, "一時チャットは 4 つまで");
    await go(page, CONV);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-error")).toContainText("4 つまで");
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toBeVisible();
  });

  test("an older center shows no button", async ({ page, stack }) => {
    putTemp(stack, false);
    await go(page, CONV);
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(page.getByTestId("composer-temp")).toHaveCount(0);
  });

  test("the permission ask has no always-allow inside the temp chat", async ({ page, stack }) => {
    putTemp(stack);
    const body = { askId: "t-ask", type: "permission", toolName: "Bash", input: { command: "ls" } };
    stack.conversations[TEMP]!.push({ kind: "ask", seq: 2, at: Date.now(), data: body });
    stack.conversationPendingAsks[TEMP] = [{ ...body, at: Date.now() }];
    await go(page, CONV);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("ask-allow")).toBeVisible();
    await expect(page.getByTestId("ask-always")).toHaveCount(0);
    delete stack.conversationPendingAsks[TEMP];
  });
}
