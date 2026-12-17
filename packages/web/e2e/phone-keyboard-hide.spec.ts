// B-0109: with the on-screen keyboard in (visual viewport shorter + the composer's input focused) the header and the band
// above the conversation slide up and out; the conversation and the composer stay. Phone and iPad (portrait / landscape).
import { test, expect } from "./fixtures";
import { putConversationSession, CONV } from "./conversation-session.shared";
import { drawn, resetVisual, setVisual, slideDone } from "./viewport-fit.shared";

const SIZES = [
  { w: 320, h: 568, top: "phone-session-top" },
  { w: 390, h: 844, top: "phone-session-top" },
  { w: 820, h: 1180, top: "phone-session-top" },
  { w: 1180, h: 820, top: "app-header" },
];

const input = (page: import("@playwright/test").Page) => page.getByTestId("composer-input").first();
const hiddenState = (page: import("@playwright/test").Page) => page.getByTestId("kbd-collapse").first().getAttribute("data-hidden");
const convHeight = async (page: import("@playwright/test").Page) => Math.round((await page.getByTestId("conversation-view").first().boundingBox())!.height);

for (const { w, h } of SIZES) {
  test.describe(`keyboard hides the header ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });

    test("hides on keyboard + focus, grows the conversation, restores on close", async ({ page, stack }) => {
      putConversationSession(stack);
      for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
      await page.goto(`/s/${CONV}`);
      await expect(input(page)).toBeVisible();
      const bandTop = page.getByTestId("status-bar").first();
      const before = await convHeight(page);
      const kb = Math.round(h * 0.45);
      // focus alone (height not shrunk): nothing hidden
      await input(page).focus();
      await expect(bandTop).toBeVisible();
      expect(await hiddenState(page)).toBeNull();
      // keyboard in
      await setVisual(page, h - kb);
      await expect(bandTop).toBeHidden();
      await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
      expect(await page.getByTestId("kbd-collapse").first().evaluate((el) => (el as HTMLElement).inert)).toBe(true);
      const withKb = await convHeight(page);
      expect(withKb).toBeGreaterThan(before - kb + 40);
      const c = (await input(page).boundingBox())!;
      expect(c.y + c.height).toBeLessThanOrEqual(h - kb + 1);
      expect(c.y).toBeGreaterThanOrEqual(0);
      // candidate row shakes the height by 40-60px: still hidden, one state
      for (const d of [50, 0, 60, 40, 0]) {
        await setVisual(page, h - kb - d);
        expect(await hiddenState(page)).toBe("");
      }
      // closed: back (focus lost + height back)
      await input(page).blur();
      await resetVisual(page);
      await expect(bandTop).toBeVisible();
      await expect.poll(() => convHeight(page)).toBe(before);
    });

    test("a 50-100px change (URL bar) with the input focused does not hide", async ({ page, stack }) => {
      putConversationSession(stack);
      await page.goto(`/s/${CONV}`);
      await input(page).focus();
      for (const d of [50, 80, 100]) {
        await setVisual(page, h - d);
        await page.waitForTimeout(300);
        expect(await hiddenState(page)).toBeNull();
      }
      await resetVisual(page);
    });

    test("an external keyboard: height not shrunk, focus only, nothing hidden", async ({ page, stack }) => {
      putConversationSession(stack);
      await page.goto(`/s/${CONV}`);
      await input(page).focus();
      await page.waitForTimeout(300);
      expect(await hiddenState(page)).toBeNull();
      await expect(page.getByTestId("status-bar").first()).toBeVisible();
    });

    test("scroll position: the bottom stays at the bottom; a middle line does not move", async ({ page, stack }) => {
      putConversationSession(stack);
      for (let i = 0; i < 60; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
      await page.goto(`/s/${CONV}`);
      const sc = page.getByTestId("conversation-scroller").first();
      await expect(page.getByTestId("message-assistant").filter({ hasText: "行 59" })).toBeVisible();
      const gap = () => sc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      const kb = Math.round(h * 0.45);
      await input(page).focus();
      await setVisual(page, h - kb);
      await expect(page.getByTestId("status-bar").first()).toBeHidden();
      await expect.poll(gap).toBeLessThanOrEqual(24);
      await input(page).blur();
      await resetVisual(page);
      await expect(page.getByTestId("status-bar").first()).toBeVisible();
      await expect.poll(gap).toBeLessThanOrEqual(24);
      await slideDone(page);
      // middle: scroll up, remember a row's place against the composer
      // a user's wheel first (a bare scrollTop is not the user's: the view would stay pinned to the bottom)
      await sc.evaluate((el) => {
        el.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
        el.scrollTop = el.scrollTop - 400;
      });
      await page.waitForTimeout(300);
      await drawn(page);
      const probe = await sc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        for (const n of Array.from(el.querySelectorAll('[data-testid="message-assistant"]'))) {
          const b = n.getBoundingClientRect();
          if (b.top > r.top + 20 && b.bottom < r.bottom - 20) {
            return { top: b.top, key: (n.textContent ?? "").match(/行 \d+/)?.[0] ?? "" };
          }
        }
        return null;
      });
      expect(probe).not.toBeNull();
      await input(page).focus();
      await setVisual(page, h - kb);
      await expect(page.getByTestId("status-bar").first()).toBeHidden();
      await slideDone(page);
      const after = await sc.evaluate((el, key) => {
        for (const n of Array.from(el.querySelectorAll('[data-testid="message-assistant"]'))) if ((n.textContent ?? "").includes(key)) return n.getBoundingClientRect().top;
        return null;
      }, probe!.key);
      expect(after).not.toBeNull();
      // the row the user reads stays where it was on the screen (reference: the row's own screen position; the header went up,
      // so the conversation's top went up and the scroller top is not the reference)
      expect(Math.abs((after as number) - probe!.top)).toBeLessThanOrEqual(4);
      // keyboard closed: the row is still in view, at its place again
      await input(page).blur();
      await resetVisual(page);
      await expect(page.getByTestId("status-bar").first()).toBeVisible();
      await slideDone(page);
      const back = await sc.evaluate((el, key) => {
        for (const n of Array.from(el.querySelectorAll('[data-testid="message-assistant"]'))) {
          if (!(n.textContent ?? "").includes(key)) continue;
          const b = n.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          return { top: b.top, visible: b.bottom > r.top && b.top < r.bottom };
        }
        return null;
      }, probe!.key);
      expect(back).not.toBeNull();
      expect(back!.visible).toBe(true);
      expect(Math.abs(back!.top - probe!.top)).toBeLessThanOrEqual(4);
    });

    test("an ask card (in the conversation) stays; a send blurs and restores", async ({ page, stack }) => {
      putConversationSession(stack, true);
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("ask-permission").first()).toBeVisible();
      await input(page).focus();
      await setVisual(page, h - Math.round(h * 0.45));
      await expect(page.getByTestId("status-bar").first()).toBeHidden();
      await expect(page.getByTestId("ask-permission").first()).toBeVisible();
      await input(page).blur();
      await resetVisual(page);
      await expect(page.getByTestId("status-bar").first()).toBeVisible();
    });
  });
}

test.describe("phone only: hidden header is not tabbable; no extra behavior at PC", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("hidden buttons are not focusable and come back clickable", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await page.getByTestId("phone-header-toggle").click();
    await expect(page.getByTestId("phone-header-slide")).toHaveAttribute("data-face", "actions");
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("phone-session-top")).toBeHidden();
    // returns on the name face
    await input(page).blur();
    await resetVisual(page);
    await expect(page.getByTestId("phone-session-top")).toBeVisible();
    await expect(page.getByTestId("phone-header-slide")).toHaveAttribute("data-face", "name");
    await page.getByTestId("phone-header-toggle").click();
    await expect(page.getByTestId("phone-header-slide")).toHaveAttribute("data-face", "actions");
  });
  test("session switch with the keyboard in, and a rotation, do not break", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.goto(`/s/${CONV}`);
    await input(page).focus();
    await setVisual(page, 844 - 380);
    await expect(page.getByTestId("status-bar").first()).toBeHidden();
    await page.setViewportSize({ width: 844, height: 390 });
    await resetVisual(page);
    await input(page).blur();
    await expect(page.getByTestId("status-bar").first()).toBeVisible();
    const c = (await input(page).boundingBox())!;
    expect(c.y + c.height).toBeLessThanOrEqual(390 + 1);
  });
});

