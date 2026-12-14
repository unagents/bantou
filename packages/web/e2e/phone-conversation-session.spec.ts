// UI7 on the phone (390x844): the session page shows a `view: conversation` session as the conversation view; with the
// keyboard in (visual viewport replaced, as phone-keyboard-follow does), the composer and the conversation's bottom stay visible.
import { expect, test } from "./fixtures";
import { CONV, conversationTests, noSideScroll, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 390, height: 844 } });

test.describe("phone: conversation session (UI7)", () => {
  conversationTests(async (page, name) => {
    await page.goto(`/s/${encodeURIComponent(name)}`);
    await expect(page.getByTestId("phone-session-page")).toBeVisible();
  });

  // L4: iOS zooms into an input under 16px.
  test("the composer input is 16px or larger", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    const input = page.getByTestId("conversation-session").getByTestId("composer-input");
    await expect(input).toBeVisible();
    expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  });

  for (const offsetTop of [0, 40]) {
    test(`the keyboard does not hide the composer (offsetTop ${offsetTop})`, async ({ page, stack }) => {
      putConversationSession(stack);
      for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
      await page.goto(`/s/${CONV}`);
      const conv = page.getByTestId("conversation-session");
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "行 29" })).toBeVisible();
      const headerBefore = (await page.getByTestId("phone-session-top").boundingBox())!;

      await page.evaluate((top) => {
        const vv = window.visualViewport!;
        Object.defineProperty(vv, "height", { configurable: true, get: () => 500 });
        Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => top });
        vv.dispatchEvent(new Event("resize"));
        vv.dispatchEvent(new Event("scroll"));
      }, offsetTop);
      const pageBox = page.getByTestId("phone-session-page");
      await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(500);
      await expect(pageBox).toHaveAttribute("data-keyboard-follow", "");
      const visibleBottom = offsetTop + 500;
      // the header stays at the visible top
      const header = (await page.getByTestId("phone-session-top").boundingBox())!;
      expect(Math.round(header.y)).toBe(offsetTop + Math.round(headerBefore.y));
      // the composer's input is inside the visible part
      await expect.poll(async () => { const b = (await conv.getByTestId("composer-input").boundingBox())!; return b.y >= offsetTop && b.y + b.height <= visibleBottom + 0.5; }).toBe(true);
      expect(await noSideScroll(page)).toBe(true);

      await page.evaluate(() => {
        const vv = window.visualViewport as unknown as Record<string, unknown>;
        delete vv.height;
        delete vv.offsetTop;
        window.visualViewport!.dispatchEvent(new Event("resize"));
      });
      await expect.poll(async () => Math.round((await pageBox.boundingBox())!.height)).toBe(844);
      await expect(conv.getByTestId("composer-input")).toBeInViewport();
    });
  }

  // With the keyboard in (the conversation gets shorter) and out again, the conversation that was at its bottom stays at
  // its bottom: the follow is cleared only by the user's own scroll, and the scroll anchoring is off (overflow-anchor: none).
  test("the conversation's bottom stays visible with the keyboard in and out", async ({ page, stack }) => {
    putConversationSession(stack);
    for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
    await page.goto(`/s/${CONV}`);
    const conv = page.getByTestId("conversation-session");
    const last = conv.getByTestId("message-assistant").filter({ hasText: "行 29" });
    await expect(last).toBeVisible();
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "height", { configurable: true, get: () => 500 });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect.poll(async () => {
      const b = await last.boundingBox();
      const c = (await conv.getByTestId("composer").boundingBox())!;
      return !!b && b.y >= 0 && b.y + b.height <= c.y + 1;
    }).toBe(true);
    await page.evaluate(() => {
      const vv = window.visualViewport as unknown as Record<string, unknown>;
      delete vv.height;
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect.poll(async () => Math.round((await page.getByTestId("phone-session-page").boundingBox())!.height)).toBe(844);
    await expect.poll(async () => {
      const b = await last.boundingBox();
      const c = (await conv.getByTestId("composer").boundingBox())!;
      const sc = conv.getByTestId("conversation-scroller");
      const gap = await sc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      return !!b && b.y >= 0 && b.y + b.height <= c.y + 1 && gap <= 24;
    }).toBe(true);
  });
});

// F1: an older center (no `protocolFeatures`) gets the same notice on the phone's list and on the session's page.
test("an older center's notice shows on the phone list and the session page; a current center shows none", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.goto("/");
  await expect(page.getByTestId("session-list-page")).toBeVisible();
  await expect(page.getByTestId("center-old-notice")).toHaveCount(0);
  stack.setProtocolFeaturesUnsupported(true);
  try {
    await page.goto("/");
    await expect(page.getByTestId("center-old-notice")).toBeVisible();
    await expect(page.getByTestId("center-old-notice")).toHaveText("center が古い。center を更新すると会話の表示が使える");
    await page.goto(`/s/${encodeURIComponent(CONV)}`);
    await expect(page.getByTestId("phone-session-page")).toBeVisible();
    await expect(page.getByTestId("center-old-notice")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  } finally {
    stack.setProtocolFeaturesUnsupported(false);
  }
});
