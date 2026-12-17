// L1-0109: reading in the middle of the conversation, the keyboard goes in and out 5 times: the row being read stays at its place
// on the screen (the error does not add up), also when the visual viewport is panned (iOS offsetTop), when a message comes in
// meanwhile and after the user's own scroll. At the bottom it stays at the bottom.
import type { Page } from "@playwright/test";

import { test, expect } from "./fixtures";
import { putConversationSession, CONV, userScroll } from "./conversation-session.shared";
import { drawn, resetVisual, setVisual, slideDone } from "./viewport-fit.shared";
import type { Stack } from "./stack";

const SIZES = [
  { w: 320, h: 568 },
  { w: 390, h: 844 },
  { w: 820, h: 1180 },
  { w: 1180, h: 820 },
];
const input = (page: Page) => page.getByTestId("composer-input").first();
const scroller = (page: Page) => page.getByTestId("conversation-scroller").first();
const gap = (page: Page) => scroller(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

/** Rows of several heights (one line, a bubble, a long text), so the estimate of a row not drawn yet is wrong. */
function fill(stack: Stack, n = 60) {
  putConversationSession(stack);
  const at = Date.now();
  for (let i = 0; i < n; i++) {
    stack.conversations[CONV]!.push({ kind: "user_message", seq: 10 + i * 2, at, data: { text: `問い ${i}`, from: { kind: "web" }, queued: false } });
    stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 11 + i * 2, at, data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}。${i % 4 === 3 ? "長い答えです。".repeat(30) : ""}` } });
  }
}
async function open(page: Page, stack: Stack) {
  fill(stack);
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("message-assistant").filter({ hasText: "行 59。" })).toBeVisible();
  await expect.poll(() => gap(page)).toBeLessThanOrEqual(24);
}
/** The place on the screen (the panned part taken off) of the row with this text; null when it is not drawn. */
const placeOf = (page: Page, text: string) =>
  scroller(page).evaluate((el, t) => {
    const row = Array.from(el.querySelectorAll('[data-testid="message-assistant"]')).find((n) => (n.textContent ?? "").includes(t));
    return row ? row.getBoundingClientRect().top - window.visualViewport!.offsetTop : null;
  }, text);
/** A row in the part that stays visible with the keyboard in. */
const pickRow = (page: Page, bottom: number) =>
  scroller(page).evaluate((el, b) => {
    const top = el.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll('[data-testid="message-assistant"]')).find((n) => n.getBoundingClientRect().top > top + 4 && n.getBoundingClientRect().top < b);
    return (row?.textContent ?? "").match(/行 \d+。/)?.[0] ?? null;
  }, bottom);
async function keyboardIn(page: Page, height: number, offsetTop = 0) {
  await input(page).focus();
  await setVisual(page, height, offsetTop);
  await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
  await slideDone(page);
}
async function keyboardOut(page: Page) {
  await input(page).blur();
  await resetVisual(page);
  await expect(page.getByTestId("kbd-collapse").first()).not.toHaveAttribute("data-hidden", "");
  await slideDone(page);
}

for (const { w, h } of SIZES) {
  test.describe(`keyboard in and out 5 times ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    const kb = Math.round(h * 0.45);

    // wait: 700ms = past the time a scroll counts as the user's own (500ms); 100ms = the input is tapped right after a scroll
    for (const [offsetTop, wait] of [[0, 700], [90, 700], [0, 100]] as const) {
      test(`the row being read stays within 4px (viewport panned ${offsetTop}px, ${wait}ms after a scroll)`, async ({ page, stack }) => {
        await open(page, stack);
        await userScroll(scroller(page), -900);
        await page.waitForTimeout(wait);
        await drawn(page);
        const row = await pickRow(page, h - kb - 130);
        expect(row).not.toBeNull();
        const start = (await placeOf(page, row!))!;
        const off: (number | null)[] = [];
        for (let i = 0; i < 5; i++) {
          await keyboardIn(page, h - kb, offsetTop);
          const a = await placeOf(page, row!);
          await keyboardOut(page);
          const b = await placeOf(page, row!);
          off.push(a === null ? null : Math.round((a - start) * 10) / 10, b === null ? null : Math.round((b - start) * 10) / 10);
        }
        console.log(`L1 cycles ${w}x${h} pan=${offsetTop} wait=${wait} ${row} ${JSON.stringify(off)}`);
        for (const o of off) {
          expect(o).not.toBeNull();
          expect(Math.abs(o!)).toBeLessThanOrEqual(4);
        }
      });
    }

    test("a message that comes in, then the user's own scroll: the row stays, the new place is kept", async ({ page, stack }) => {
      await open(page, stack);
      await userScroll(scroller(page), -900);
      await page.waitForTimeout(700);
      const row = (await pickRow(page, h - kb - 130))!;
      const start = (await placeOf(page, row))!;
      // while the header slides out
      await input(page).focus();
      await setVisual(page, h - kb);
      stack.conversationPush(CONV, { kind: "assistant_block", messageId: "new1", index: 0, block: "text", text: "途中で届いた文" });
      await expect(page.getByTestId("conversation-unseen")).toBeVisible();
      await slideDone(page);
      expect(Math.abs((await placeOf(page, row))! - start)).toBeLessThanOrEqual(4);
      // the user scrolls with the keyboard in: from now on that place is the one kept, not the first one
      await userScroll(scroller(page), -60);
      await page.waitForTimeout(700);
      const moved = (await placeOf(page, row))!;
      expect(Math.abs(moved - start - 60)).toBeLessThanOrEqual(30); // rows above may get their real height while scrolling
      await keyboardOut(page);
      expect(Math.abs((await placeOf(page, row))! - moved)).toBeLessThanOrEqual(4);
    });

    test("at the bottom: stays at the bottom, also with a message that comes in during the slide", async ({ page, stack }) => {
      await open(page, stack);
      for (let i = 0; i < 3; i++) {
        await input(page).focus();
        await setVisual(page, h - kb);
        stack.conversationPush(CONV, { kind: "assistant_block", messageId: `b${i}`, index: 0, block: "text", text: `下で届いた文 ${i}` });
        await expect(page.getByText(`下で届いた文 ${i}`)).toBeVisible();
        await slideDone(page);
        await expect.poll(() => gap(page)).toBeLessThanOrEqual(1);
        await keyboardOut(page);
        await expect.poll(() => gap(page)).toBeLessThanOrEqual(1);
      }
      await expect(page.getByTestId("conversation-unseen")).toHaveCount(0);
    });
  });
}
