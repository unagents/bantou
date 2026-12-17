// E1: the temporary chat (sub cap). Shared by the phone / iPad / PC specs: the fake center gets `temp-chat-v1`.
import { expect, type Page } from "@playwright/test";
import type { Stack } from "./stack";
import { CONV, noSideScroll, openTempChat, putConversationSession, tempButton } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const TEMP = `${CONV}#temp`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

function putTemp(stack: Stack, on = true, err: string | null = null) {
  putConversationSession(stack);
  stack.setTempChat(on, err);
  stack.tempCalls.length = 0;
  stack.interruptRequests.length = 0;
  stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
}

/** `go` opens the session page (phone: /s/<name>, PC: the board with the session). */
export function tempChatTests(test: typeof import("./fixtures").test, go: (page: Page, name: string, query?: string) => Promise<void>) {
  test.afterEach(({ stack }) => (stack.setTempChat(false), stack.setTempOpenDelay(0)));

  test("open, send, back: a different frame; main's draft stays", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const btn = await tempButton(page);
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(Math.round(box.width)).toBe(44);
    expect(Math.round(box.height)).toBe(44);
    await expect(btn).toHaveAttribute("aria-label", "一時チャットを開く");
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("main の下書き");
    await btn.click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("temp-band")).not.toContainText("戻ると消えます");
    expect(page).toHaveURL(/temp=1/);
    await expect.poll(() => stack.tempCalls).toEqual([`open:${CONV}`]); // the band is there before the center is asked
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
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) expect(Math.round((await back.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await back.click();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    expect(page).not.toHaveURL(/temp=1/);
    await expect.poll(() => stack.tempCalls).toEqual([`open:${CONV}`, `close:${CONV}`]);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("main の下書き");
  });

  test("the band is one slim row (28px with its line), without the note; the back button hits 44px down; no overlap", async ({ page, stack }) => {
    putTemp(stack);
    stack.setTempOpenDelay(600);
    await go(page, CONV);
    await (await tempButton(page)).click();
    const band = page.getByTestId("temp-band");
    await expect(band).toBeVisible();
    await expect(band).not.toContainText("戻ると消えます");
    await expect(page.getByTestId("temp-starting")).toBeVisible(); // starting: still one row
    expect((await band.boundingBox())!.height).toBeLessThanOrEqual(28);
    await expect(page.getByTestId("temp-starting")).toHaveCount(0);
    const bb = (await band.boundingBox())!;
    expect(bb.height).toBeLessThanOrEqual(28);
    const title = (await page.getByTestId("temp-band-title").boundingBox())!;
    const back = (await page.getByTestId("temp-back").boundingBox())!;
    expect(title.x + title.width).toBeLessThanOrEqual(back.x + 0.5);
    const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    if (coarse) {
      expect(back.height).toBeGreaterThanOrEqual(44);
      expect(back.width).toBeGreaterThanOrEqual(44);
      const x = back.x + back.width / 2;
      const hit = await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest("[data-testid]")?.getAttribute("data-testid"), [x, bb.y + bb.height + 10]);
      expect(hit).toBe("temp-back");
      const above = await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest("[data-testid=temp-back]") !== null, [x, bb.y - 2]);
      expect(above).toBe(false);
      await page.mouse.click(x, bb.y + bb.height + 10);
      await expect(band).toHaveCount(0);
    }
  });

  test("while the band slides back in (keyboard out) it is clipped to its own row; once in, the back button reaches below it again", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    await (await tempButton(page)).click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("temp-opening")).toHaveCount(0);
    test.skip(!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)), "touch only");
    const clip = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="temp-band"]')!.parentElement!).clipPath);
    const input = page.getByTestId("composer-input").filter({ visible: true });
    await input.focus();
    await setVisual(page, Math.round(page.viewportSize()!.height * 0.55));
    await expect(page.getByTestId("temp-band")).toBeHidden();
    await page.evaluate(() => new Promise<void>((r) => setTimeout(r, 250)));
    // read the clip in the first frames of the slide
    const during = page.evaluate(() => new Promise<string>((done) => {
      const box = document.querySelector('[data-testid="temp-band"]')!.closest('[data-testid="kbd-collapse"]')!;
      new MutationObserver((_, o) => { if (box.hasAttribute("data-hidden")) return; o.disconnect(); done(getComputedStyle(box.firstElementChild!).clipPath); }).observe(box, { attributes: true });
    }));
    await resetVisual(page);
    expect(await during).toMatch(/^inset/);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect.poll(clip).toBe("none");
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
    await openTempChat(page);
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
    await openTempChat(page);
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
    await openTempChat(page);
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
    await openTempChat(page);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect.poll(() => stack.tempCalls).toEqual([`open:${CONV}`, `open:${CONV}`]);
    await page.goBack();
    await expect(page.getByTestId("temp-band")).toHaveCount(0);
    await expect.poll(() => stack.tempCalls.at(-1)).toBe(`close:${CONV}`);
  });

  test("a failure shows the reason in the temp frame (no silent return to main)", async ({ page, stack }) => {
    putTemp(stack, true, "一時チャットは 4 つまで");
    await go(page, CONV);
    await openTempChat(page);
    await expect(page.getByTestId("temp-open-failed-reason")).toContainText("4 つまで");
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("temp-open-retry")).toBeVisible();
    await expect(page.getByTestId("composer-input").filter({ visible: true })).toBeVisible();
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
    await openTempChat(page);
    await expect(page.getByTestId("ask-allow")).toBeVisible();
    await expect(page.getByTestId("ask-always")).toHaveCount(0);
    delete stack.conversationPendingAsks[TEMP];
  });

  test("D15-1: main working with background work shows only 待機 in the temp band (no 作業中 / interrupt); the temp's own run shows working + interrupt", async ({ page, stack }) => {
    putTemp(stack);
    stack.center.tools.set("session_list", [
      { name: CONV, state: "connected", view: "conversation", activity: "working", background: { subagents: 2, tasks: 2 } },
      { name: "alpha", state: "connected" },
    ]);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("status-work").filter({ visible: true })).toBeVisible();
    await openTempChat(page);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    const vis = (id: string) => (id === "interrupt-available" ? conv.locator(`[data-testid="status-interrupt"], [data-testid="composer-interrupt"]:not([aria-disabled="true"])`) : conv.getByTestId(id)).filter({ visible: true });
    await expect(vis("status-work")).toHaveText("待機");
    await expect(vis("status-work")).not.toContainText("作業中");
    await expect(vis("interrupt-available")).toHaveCount(0);
    await expect(vis("status-background")).toHaveCount(0);
    stack.conversationPush(TEMP, { kind: "status", state: "running" });
    await expect(vis("status-work")).toHaveText("作業中");
    await expect(vis("interrupt-available")).toBeVisible();
    await expect(vis("status-background")).toHaveCount(0);
  });

  test("D16: while the temp chat answers, interrupt goes to <name>#temp only, never to main", async ({ page, stack }) => {
    putTemp(stack);
    stack.center.tools.set("session_list", [
      { name: CONV, state: "connected", view: "conversation", activity: "working", background: { subagents: 2, tasks: 2 } },
      { name: "alpha", state: "connected" },
    ]);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(page.getByTestId("temp-band")).toBeVisible();
    stack.conversationPush(TEMP, { kind: "status", state: "running" });
    const stop = conv.locator(`[data-testid="status-interrupt"], [data-testid="composer-interrupt"]:not([aria-disabled="true"])`).filter({ visible: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect.poll(() => stack.interruptRequests).toEqual([TEMP]);
    expect(stack.interruptRequests).not.toContain(CONV);
  });

  test("D15-2: closed from elsewhere: the notice + reopen; the draft stays; reopen opens a new one", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    await conv.getByTestId("composer-input").filter({ visible: true }).fill("書きかけ");
    stack.tempGone(CONV);
    await expect(conv.getByTestId("temp-closed")).toContainText("一時チャットは閉じられました");
    const rb = page.getByTestId("temp-reopen");
    expect(Math.round((await rb.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("書きかけ");
    const sendBtn = page.getByTestId("composer-send").filter({ visible: true });
    if (await sendBtn.count()) await expect(sendBtn).toHaveAttribute("aria-disabled", "true");
    await expect(conv.getByTestId("composer-temp-closed")).toBeVisible();
    stack.conversations[TEMP] = [];
    await rb.click();
    await expect(conv.getByTestId("temp-closed")).toHaveCount(0);
    await expect(conv.getByTestId("composer-input").filter({ visible: true })).toHaveValue("書きかけ");
    await expect.poll(() => stack.tempCalls.filter((c) => c.startsWith("open:")).length).toBe(2);
  });

  test("D15-2: the center started again and forgot the temp chat", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    stack.centerDown();
    stack.tempGone(CONV, false);
    stack.centerUp("epoch-2");
    await expect(conv.getByTestId("temp-closed")).toBeVisible({ timeout: 30_000 });
  });

  test("D15-2: a plain disconnect does not say closed", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    stack.centerDown();
    await page.waitForTimeout(1500);
    await expect(conv.getByTestId("temp-closed")).toHaveCount(0);
    stack.centerUp("e2e-epoch");
    await page.waitForTimeout(1500);
    await expect(conv.getByTestId("temp-closed")).toHaveCount(0);
  });

  test("D15-3: the permission card shows the reason (none: nothing)", async ({ page, stack }) => {
    putTemp(stack);
    const at = Date.now();
    const a = { askId: "t-r", type: "permission", toolName: "Bash", input: { command: "npx x" }, reason: "判定表に無い command（npx）。変える可能性が在ります" };
    const b = { askId: "t-n", type: "permission", toolName: "Bash", input: { command: "ls" }, reason: null };
    stack.conversations[TEMP]!.push({ kind: "ask", seq: 2, at, data: a }, { kind: "ask", seq: 3, at, data: b });
    stack.conversationPendingAsks[TEMP] = [{ ...a, at }, { ...b, at }];
    await go(page, CONV);
    await openTempChat(page);
    await expect(page.getByTestId("ask-reason")).toHaveCount(1);
    await expect(page.getByTestId("ask-reason")).toContainText("判定表に無い command（npx）");
    delete stack.conversationPendingAsks[TEMP];
  });

  test("D15-4: while opening, 開いています… shows and typing works; the send waits for the open", async ({ page, stack }) => {
    putTemp(stack);
    stack.setTempOpenDelay(5000);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await openTempChat(page);
    await expect(conv.getByTestId("temp-opening")).toContainText("開いています");
    const input = conv.getByTestId("composer-input").filter({ visible: true });
    await expect(input).toBeEnabled();
    await input.fill("先に打った");
    const send = page.getByTestId("composer-send").filter({ visible: true });
    if (await send.count()) await send.click();
    else await input.press("Enter");
    expect(stack.sendMessageRequests).toEqual([]);
    await expect(conv.getByTestId("composer-notice")).toContainText("開いたら送ります");
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: TEMP, text: "先に打った" }]);
  });
}
