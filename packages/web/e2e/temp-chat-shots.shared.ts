// D17: pictures + sizes of the temp chat's permission card (with reason), interrupt button, band, opening and closed notice.
import { expect, type Page } from "@playwright/test";
import type { Stack } from "./stack";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

const TEMP = `${CONV}#temp`;
const OUT = process.env.D17_OUT ?? "";
const CMD = "npx some-tool --flag value " + "x".repeat(170);
const REASON = "判定表に無い command（npx）。変える可能性が在ります。" + "理".repeat(44);

function putTemp(stack: Stack) {
  putConversationSession(stack);
  stack.setTempChat(true);
  stack.tempCalls.length = 0;
  stack.interruptRequests.length = 0;
  stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
}
const askBody = { askId: "t-r", type: "permission", toolName: "Bash", input: { command: CMD }, reason: REASON };

export function tempShotsTests(test: typeof import("./fixtures").test, tag: string, touch: boolean, go: (page: Page, name: string) => Promise<void>) {
  test.afterEach(({ stack }) => (stack.setTempChat(false), stack.setTempOpenDelay(0)));

  async function checkCard(page: Page, name: string) {
    const conv = page.getByTestId("conversation-session");
    const card = conv.getByTestId("ask-permission").filter({ visible: true });
    await expect(card).toBeVisible();
    await expect(page.getByTestId("ask-reason")).toContainText("判定表に無い");
    await card.scrollIntoViewIfNeeded();
    if (OUT) await page.screenshot({ path: `${OUT}/${tag}-${name}.png` });
    expect(await noSideScroll(page)).toBe(true);
    const vp = page.viewportSize()!;
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
    for (const id of ["ask-allow", "ask-deny"]) {
      const b = await card.getByTestId(id).boundingBox();
      if (!b) continue;
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 0.5);
      if (touch && vp.width < 1024) expect(Math.round(b.height)).toBeGreaterThanOrEqual(44);
      console.log(`E2E_NUMS ${tag} ${id} ${Math.round(b.width)}x${Math.round(b.height)}`);
    }
  }

  test("D17-1: card with reason, ask put in BEFORE opening", async ({ page, stack }) => {
    putTemp(stack);
    const at = Date.now();
    stack.conversations[TEMP]!.push({ kind: "ask", seq: 2, at, data: askBody });
    stack.conversationPendingAsks[TEMP] = [{ ...askBody, at }];
    await go(page, CONV);
    await page.getByTestId("composer-temp").click();
    await checkCard(page, "card-before");
    delete stack.conversationPendingAsks[TEMP];
  });

  test("D17-2: card with reason, ask arrives AFTER opening", async ({ page, stack }) => {
    putTemp(stack);
    await go(page, CONV);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(page.getByTestId("conversation-session").getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    const at = Date.now();
    stack.conversationPendingAsks[TEMP] = [{ ...askBody, at }];
    stack.conversationPush(TEMP, { kind: "ask", ...askBody });
    await checkCard(page, "card-after");
    delete stack.conversationPendingAsks[TEMP];
  });

  test("D17-3: interrupt button size, temp vs main", async ({ page, stack }) => {
    putTemp(stack);
    stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", activity: "working" }, { name: "alpha", state: "connected" }]);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const mainStop = conv.locator(`[data-testid="status-interrupt"], [data-testid="composer-interrupt"]:not([disabled])`).filter({ visible: true });
    await expect(mainStop).toBeVisible();
    const m = (await mainStop.boundingBox())!;
    await conv.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    stack.conversationPush(TEMP, { kind: "status", state: "running" });
    const stop = conv.locator(`[data-testid="status-interrupt"], [data-testid="composer-interrupt"]:not([disabled])`).filter({ visible: true });
    await expect(stop).toBeVisible();
    const t = (await stop.boundingBox())!;
    console.log(`E2E_NUMS ${tag} interrupt main=${Math.round(m.width)}x${Math.round(m.height)} temp=${Math.round(t.width)}x${Math.round(t.height)}`);
    if (OUT) await page.screenshot({ path: `${OUT}/${tag}-interrupt.png` });
    expect(Math.round(t.height)).toBeGreaterThanOrEqual(Math.round(m.height));
    if (touch && page.viewportSize()!.width < 1024) expect(Math.round(t.height)).toBeGreaterThanOrEqual(44);
  });

  test("D17-4: band, opening, closed notice", async ({ page, stack }) => {
    putTemp(stack);
    stack.setTempOpenDelay(4000);
    await go(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await conv.getByTestId("composer-temp").click();
    await expect(conv.getByTestId("temp-opening")).toContainText("開いています");
    if (OUT) await page.screenshot({ path: `${OUT}/${tag}-opening.png` });
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "一時の最初の応答" })).toBeVisible();
    if (OUT) await page.screenshot({ path: `${OUT}/${tag}-band.png` });
    stack.tempGone(CONV);
    await expect(conv.getByTestId("temp-closed")).toContainText("一時チャットは閉じられました");
    if (OUT) await page.screenshot({ path: `${OUT}/${tag}-closed.png` });
    expect(await noSideScroll(page)).toBe(true);
  });
}
