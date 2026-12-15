// Scroll position of the line being read: reading older pages, a new line arriving, and a notice group growing move it by <= 2px;
// at the tail the view follows. Run at the phone (390x844) and PC (1440x900) sizes.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const SIZES = [
  { name: "phone", width: 390, height: 844, url: `/s/${CONV}` },
  { name: "pc", width: 1440, height: 900, url: `/s/${CONV}` },
];

/** The line (by its text) nearest the middle of the scroller, and its y inside the scroller. */
const probe = (page: Page) =>
  page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>('[data-testid="conversation-scroller"]')!;
    const r = sc.getBoundingClientRect();
    const mid = r.top + r.height / 2;
    let best: { text: string; y: number; d: number } | null = null;
    for (const el of sc.querySelectorAll<HTMLElement>('[data-testid="message-assistant"]')) {
      const t = el.textContent?.match(/行 \d+/)?.[0];
      if (!t) continue;
      const b = el.getBoundingClientRect();
      const d = Math.abs(b.top - mid);
      if (!best || d < best.d) best = { text: t, y: b.top - r.top, d };
    }
    return { text: best?.text ?? "", y: best?.y ?? 0, top: sc.scrollTop, gap: sc.scrollHeight - sc.scrollTop - sc.clientHeight };
  });
const yOf = (page: Page, text: string) =>
  page.evaluate((t) => {
    const sc = document.querySelector<HTMLElement>('[data-testid="conversation-scroller"]')!;
    const r = sc.getBoundingClientRect();
    for (const el of sc.querySelectorAll<HTMLElement>('[data-testid="message-assistant"]')) if (el.textContent?.match(/行 \d+/)?.[0] === t) return el.getBoundingClientRect().top - r.top;
    return null;
  }, text);

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("reading older pages, a new line and a growing notice group keep the read line within 2px; the tail is followed", async ({ page, stack }) => {
      putConversationSession(stack);
      const at = Date.now();
      const log = stack.conversations[CONV]!;
      let seq = 10;
      for (let i = 0; i < 160; i++) {
        log.push({ kind: "assistant_block", seq: seq++, at, data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
        if (i % 40 === 20) for (const n of ["alpha_new", "beta_new"]) log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: `system:${n}`, text: `${n}: x` } });
      }
      stack.conversationPaged[CONV] = 40;
      await page.goto(size.url);
      const conv = page.getByTestId("conversation-session");
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "行 159" })).toBeVisible();
      const sc = conv.getByTestId("conversation-scroller");

      // tail: a new line arrives and the view follows
      stack.conversationPush(CONV, { kind: "assistant_block", messageId: "n0", index: 0, block: "text", text: "行 160" });
      await expect(conv.getByTestId("message-assistant").filter({ hasText: "行 160" })).toBeVisible();
      await expect.poll(async () => (await probe(page)).gap).toBeLessThanOrEqual(24);

      // read upward: older pages load while the user reads the middle line
      await sc.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 2); });
      await expect.poll(async () => (await probe(page)).text).not.toBe("");
      // near the top: the older page is read in while a line is being read; the line must not move
      for (let k = 0; k < 3; k++) {
        await sc.evaluate((el) => { el.scrollTop = el.clientHeight * 0.4; });
        await page.waitForTimeout(150);
        const p0 = await probe(page);
        const before = (await probe(page)).text;
        await expect.poll(async () => await yOf(page, before)).not.toBeNull();
        const y0 = (await yOf(page, before))!;
        await page.waitForTimeout(900);
        const y1 = await yOf(page, before);
        expect(y1, `older read #${k} (${p0.text})`).not.toBeNull();
        expect(Math.abs(y1! - y0), `older read #${k}`).toBeLessThanOrEqual(2);
      }

      // pin a line, then older read / new line / group growth must not move it
      // Reading is a user's scroll (a wheel), not a script's scrollTop: a programmatic scroll never leaves the tail, so the view
      // would keep following it and a new line would (rightly) move the line being looked at by its own height.
      const box = (await sc.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -700);
      await page.waitForTimeout(800);
      const pin = await probe(page);
      expect(pin.gap, "pinned in the middle, not at the tail").toBeGreaterThan(100);
      await page.waitForTimeout(500);
      // idle baseline: nothing arrives, the line must not move by itself
      expect(Math.abs(((await yOf(page, pin.text)) ?? 9999) - pin.y), "idle").toBeLessThanOrEqual(2);
      const drift = async () => Math.abs(((await yOf(page, pin.text)) ?? 9999) - pin.y);
      stack.conversationPush(CONV, { kind: "assistant_block", messageId: "n1", index: 0, block: "text", text: "行 161" });
      await page.waitForTimeout(400);
      expect(await drift()).toBeLessThanOrEqual(2);
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:gamma_new", text: "gamma_new: y" });
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:delta_new", text: "delta_new: y" });
      await page.waitForTimeout(400);
      expect(await drift()).toBeLessThanOrEqual(2);
      // a tool run arrives and grows; a notice group grows ("通知 N 件"); "許可を確認中" appears and goes
      stack.conversationPush(CONV, { kind: "tool_call", toolUseId: "tx1", name: "Bash", input: { command: "ls", description: "一覧" } });
      await page.waitForTimeout(400);
      expect(await drift(), "tool run arrives").toBeLessThanOrEqual(2);
      stack.conversationPush(CONV, { kind: "tool_call", toolUseId: "tx2", name: "Read", input: { file_path: "/x/y.ts" } });
      stack.conversationPush(CONV, { kind: "tool_result", toolUseId: "tx1", content: "a\nb", isError: false });
      await page.waitForTimeout(400);
      expect(await drift(), "tool run grows").toBeLessThanOrEqual(2);
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:eps_new", text: "eps_new: y" });
      await page.waitForTimeout(300);
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:zeta_new", text: "zeta_new: y" });
      await page.waitForTimeout(400);
      expect(await drift(), "notice group grows").toBeLessThanOrEqual(2);
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:permission_check_status", text: "checking", toolUseId: "tx2" });
      await page.waitForTimeout(400);
      expect(await drift(), "permission check appears").toBeLessThanOrEqual(2);
      stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:permission_check_status", text: "done", toolUseId: "tx2" });
      await page.waitForTimeout(400);
      expect(await drift(), "permission check goes").toBeLessThanOrEqual(2);
      // open a notice group above the pinned line (if one is in the DOM) and keep it open
      const group = conv.getByTestId("notice-group-line").first();
      if (await group.isVisible()) {
        // dispatch, not click(): click() scrolls an off-screen line into view first, which is the user's scroll, not an anchor failure
        await group.dispatchEvent("click");
        await page.waitForTimeout(400);
        expect(await drift()).toBeLessThanOrEqual(2);
      }
      console.log(`scroll-anchor ${size.name}: pinned ${pin.text} drift=${await drift()}px`);
    });
  });
}
