// L1-0109: the interrupt button next to send. 12px or more between them, and a tap in between does nothing. When there is nothing
// to interrupt, a tap keeps the focus (the keyboard), the header out and the draft, and sends nothing; it is read as disabled.
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Stack } from "./stack";
import { CONV, putConversationSession } from "./conversation-session.shared";
import { setVisual } from "./viewport-fit.shared";

const DRAFT = "書きかけの文";
const vis = (page: Page, id: string) => page.getByTestId("conversation-session").getByTestId(id).filter({ visible: true });
const box = async (page: Page, id: string) => (await vis(page, id).boundingBox())!;
const state = (page: Page) =>
  page.evaluate(() => {
    const i = Array.from(document.querySelectorAll<HTMLTextAreaElement>('[data-testid="composer-input"]')).find((e) => e.getBoundingClientRect().width > 0);
    return { focus: !!i && document.activeElement === i, text: i?.value, hidden: document.querySelector('[data-testid="kbd-collapse"]')!.hasAttribute("data-hidden") };
  });

async function open(page: Page, stack: Stack, working: boolean) {
  putConversationSession(stack);
  stack.interruptRequests.length = 0;
  await page.goto(`/s/${CONV}`);
  await expect(vis(page, "composer-input")).toBeVisible();
  await expect(vis(page, "message-assistant").first()).toBeVisible();
  await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);
  stack.conversationPush(CONV, { kind: "status", state: working ? "running" : "idle" });
  await expect(vis(page, "status-work")).toHaveText(working ? "作業中" : "待機");
}
async function typing(page: Page, h: number) {
  await vis(page, "composer-input").tap();
  await vis(page, "composer-input").fill(DRAFT);
  await setVisual(page, h - Math.round(h * 0.45));
  await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
  await page.waitForTimeout(300);
}

for (const [w, h] of [[320, 568], [390, 844], [820, 1180], [1180, 820]] as const) {
  test.describe(`interrupt guard ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });

    test("12px or more to send (one row and two rows); a tap in between does nothing", async ({ page, stack }) => {
      await open(page, stack, true);
      const apart = async () => {
        const s = await box(page, "composer-interrupt");
        const e = await box(page, "composer-send");
        expect(s.width).toBeGreaterThanOrEqual(43.5);
        expect(e.width).toBeGreaterThanOrEqual(43.5);
        expect(e.x - (s.x + s.width)).toBeGreaterThanOrEqual(12);
        expect(e.x + e.width).toBeLessThanOrEqual(w + 0.5);
        return { from: s.x + s.width, to: e.x, y: s.y + s.height / 2 };
      };
      const one = await apart();
      expect((await box(page, "composer-input")).width).toBeGreaterThanOrEqual(120);
      await page.touchscreen.tap((one.from + one.to) / 2, one.y);
      await page.waitForTimeout(200);
      expect(await state(page)).toEqual({ focus: false, text: "", hidden: false });
      await typing(page, h);
      const two = await apart();
      for (const x of [two.from + 1.5, (two.from + two.to) / 2, two.to - 1.5]) {
        await page.touchscreen.tap(x, two.y);
        await page.waitForTimeout(150);
        expect(await state(page)).toEqual({ focus: true, text: DRAFT, hidden: true });
      }
      expect(stack.interruptRequests).toEqual([]);
      expect(stack.sendMessageRequests).toEqual([]);
      // each button still answers at its own edge
      const s = await box(page, "composer-interrupt");
      await page.touchscreen.tap(s.x + s.width - 4, s.y + s.height / 2);
      await expect.poll(() => stack.interruptRequests).toEqual([CONV]);
      expect(stack.sendMessageRequests).toEqual([]);
    });

    test("nothing to interrupt: a tap keeps focus, keyboard, header and draft, and sends nothing; read as disabled", async ({ page, stack }) => {
      await open(page, stack, false);
      await typing(page, h);
      const stop = vis(page, "composer-interrupt");
      await expect(stop).toHaveAttribute("aria-disabled", "true");
      await expect(page.getByRole("button", { name: "割り込み", disabled: true })).toBeVisible();
      for (let i = 0; i < 2; i++) {
        const b = await box(page, "composer-interrupt");
        await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
        await page.waitForTimeout(400); // past the grace of a lost focus
        expect(await state(page)).toEqual({ focus: true, text: DRAFT, hidden: true });
      }
      expect(stack.interruptRequests).toEqual([]);
      expect(stack.sendMessageRequests).toEqual([]);
      // work begins: the same button interrupts
      stack.conversationPush(CONV, { kind: "status", state: "running" });
      await expect(stop).not.toHaveAttribute("aria-disabled", "true");
      await stop.tap();
      await expect.poll(() => stack.interruptRequests).toEqual([CONV]);
      expect(await state(page)).toEqual({ focus: true, text: DRAFT, hidden: true });
    });
  });
}
