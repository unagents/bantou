import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions, openPhoneName } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

// H6b: measured widths (the drawn text via Range vs its box), not "looks fine".
// 1 band: the model name shows whole when there is room; only a crowded band cuts it (level >= 4).
// 2 name face: 「つながらない」 and the instructions mark are never cut; the name gives way (ellipsis); the model mark hides whole first.
// 3 after a rotation the model mark comes back once it fits. 4 stacked narrow (<= 359) with remote running: icon and label share one line.
const WIDTHS = [320, 359, 360, 375, 390, 402, 430];
const MODEL = "claude-sonnet-5-5-20260101";
const NAMES = ["bantou", "bantou-cap", "session-name-21-char", "long-session-name-forty-eight-characters-0001"];
type W = { text: number; box: number };
const widths = (page: Page, id: string, scope?: string): Promise<W> =>
  page.locator(scope ? `[data-testid='${scope}'] [data-testid='${id}']` : `[data-testid='${id}']`).first().evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return { text: r.getBoundingClientRect().width, box: el.getBoundingClientRect().width };
  });
const noX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

type St = { name: string; work: boolean; perm?: boolean; relogin?: boolean; sub?: number; queued?: number };
const STATES: St[] = [
  { name: "idle", work: false },
  { name: "working", work: true },
  { name: "crowded", work: true, perm: true, sub: 2, queued: 1 },
  { name: "relogin", work: false, relogin: true },
];
for (const w of WIDTHS) {
  test.describe(`band model name ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 } });
    for (const st of STATES) {
      test(st.name, async ({ page, stack }) => {
        putConversationSession(stack);
        const at = Date.now();
        const log = stack.conversations[CONV]!;
        let seq = 10;
        log.push({ kind: "status", seq: seq++, at, data: { state: st.work ? "running" : "idle", model: MODEL, permissionMode: "default" } });
        if (st.perm) log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: "system:permission_check_status", text: "checking", agentId: "a1" } });
        for (let i = 0; i < (st.queued ?? 0); i++) log.push({ kind: "user_message", seq: seq++, at, data: { text: "q", from: { kind: "desktop" }, queued: true } });
        log.push({ kind: "context", seq: seq++, at, data: { totalTokens: 220, percentage: 22 } });
        stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", background: { subagents: st.sub ?? 0, tasks: 0 }, ...(st.relogin ? { auth: "login_required" } : {}) }, { name: "alpha", state: "connected" }]);
        await page.goto(`/s/${CONV}`);
        const sb = page.getByTestId("status-bar");
        await expect(sb.getByTestId("context-usage")).toBeVisible();
        await page.waitForTimeout(400);
        const level = Number(await sb.getAttribute("data-level"));
        const hasModel = (await sb.getByTestId("status-model").count()) > 0;
        const info = { level, hasModel, model: hasModel ? await widths(page, "status-model", "status-bar") : null };
        console.log(`BAND ${w} ${st.name}`, JSON.stringify(info));
        if (hasModel) {
          const m = info.model!;
          if (level <= 3) expect(m.text, "model cut although level <= 3").toBeLessThanOrEqual(m.box + 0.5);
          else expect(m.box).toBeGreaterThanOrEqual(47.5);
        } else expect(level).toBe(5);
        if (!st.work && !st.relogin && w >= 375) { expect(level).toBeLessThanOrEqual(3); expect(hasModel).toBe(true); }
        if (st.work) {
          await expect(sb.getByTestId("status-interrupt")).toHaveCount(0);
          const b = (await page.getByTestId("composer-interrupt").boundingBox())!;
          expect(b.width).toBeGreaterThanOrEqual(43.5);
          expect(b.height).toBeGreaterThanOrEqual(43.5);
          expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
        }
        const ctx = await widths(page, "context-usage", "status-bar");
        expect(ctx.text).toBeLessThanOrEqual(ctx.box + 0.5);
        expect(await noX(page)).toBeLessThanOrEqual(0);
      });
    }
  });
}

for (const w of [320, 360, 390, 430]) {
  test.describe(`name face ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 }, hasTouch: true });
    test.afterEach(({ stack }) => void stack.center.tools.delete("sessions_unreachable"));
    for (const name of NAMES) {
      for (const unreachable of [false, true]) {
        test(`${name}${unreachable ? " + つながらない" : ""}`, async ({ page, stack }) => {
          stack.center.tools.delete("sessions_unreachable");
          stack.center.tools.set("session_list", unreachable ? [] : [{ name, state: "connected", model: null, effectiveModel: "opus", instructions: true }]);
          if (unreachable) stack.center.tools.set("sessions_unreachable", "center down" as never);
          await page.goto(`/s/${name}`);
          await expect(page.getByTestId("session-bar-name")).toBeVisible();
          await openPhoneName(page);
          await page.waitForTimeout(400);
          const nm = await widths(page, "session-bar-name");
          const slide = (await page.getByTestId("phone-header-slide").boundingBox())!;
          const markShown = (await page.getByTestId("session-model-mark-box").count()) > 0 && (await page.getByTestId("session-model-mark-box").getAttribute("inert")) === null;
          console.log(`NAME ${w} ${name} unreach=${unreachable}`, JSON.stringify({ nm, markShown }));
          if (unreachable) {
            const u = await widths(page, "session-unreachable");
            expect(u.text, "つながらない cut").toBeLessThanOrEqual(u.box + 0.5);
            const ub = (await page.getByTestId("session-unreachable").boundingBox())!;
            expect(ub.x + ub.width).toBeLessThanOrEqual(slide.x + slide.width + 0.5);
          } else {
            const im = page.getByTestId("session-instructions-mark");
            if (await im.count()) { const b = (await im.boundingBox())!; expect(b.width).toBeGreaterThanOrEqual(13); expect(b.x + b.width).toBeLessThanOrEqual(slide.x + slide.width + 0.5); }
          }
          // the mark gives way before the name: a cut name means no mark
          if (nm.text > nm.box + 0.5) expect(markShown, "name cut while the mark is shown").toBe(false);
          // a name that fits is not cut, not even by 0.02px (the ellipsis shows for any overflow)
          if (name.length <= 21 && w >= 360 && !unreachable) expect(nm.text, "name cut by a sub-pixel").toBeLessThanOrEqual(nm.box + 0.01);
          // beside 「つながらない」 how much fits depends on the font (it is wider on macOS than on Linux): a cut name means the row is full, and it is cut by more than a sub-pixel
          if (unreachable && nm.text > nm.box + 0.01) {
            const free = await page.getByTestId("session-bar").evaluate((bar) => {
              const right = Math.max(...[...bar.children].map((c) => c.getBoundingClientRect().right));
              return bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight) - right;
            });
            expect(free, "name cut although the row has room").toBeLessThanOrEqual(0.5);
            expect(nm.text - nm.box, "name cut by a sub-pixel").toBeGreaterThan(1);
          }
          if (name.length <= 10) expect(nm.text, "short name cut").toBeLessThanOrEqual(nm.box + 0.01);
          expect(await noX(page)).toBeLessThanOrEqual(0);
        });
      }
    }
  });
}

test.describe("rotation brings the model mark back", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });
  test("320 -> 844 -> 320", async ({ page, stack }) => {
    const name = "session-name-21-char";
    stack.center.tools.set("session_list", [{ name, state: "connected", model: null, effectiveModel: "opus" }]);
    await page.goto(`/s/${name}`);
    await openPhoneName(page);
    const shown = async () => (await page.getByTestId("session-model-mark-box").getAttribute("inert")) === null;
    await page.waitForTimeout(400);
    const at320 = await shown();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(shown, { timeout: 5000 }).toBe(true);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(shown, { timeout: 5000 }).toBe(at320);
    console.log("ROTATE 320 shown", at320);
    expect(at320).toBe(false);
  });
});

for (const w of [320, 340, 359, 360, 390]) {
  test.describe(`remote running ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 }, hasTouch: true });
    test("icon, label and count share one line", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "bantou", state: "connected", model: null, effectiveModel: "opus" }]);
      const seedRemote = (n: number) => stack.center.tools.set("remote_list", Array.from({ length: n }, (_, i) => ({ remote_id: `r${i}`, session: "bantou", server: "s", state: "running", createdAt: "2026-11-03T10:00:00.000Z" })) as never);
      // vertical offsets (from the button's top) of the icon and of the label: remote must equal its siblings' (stacked <= 359 puts icon over label)
      const offs = (id: string) => page.getByTestId(id).first().evaluate((btn) => {
        const top = btn.getBoundingClientRect().top;
        const icon = btn.querySelector("svg, [class*='i-lucide']") as HTMLElement | null;
        const tw = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
        let n: Node | null;
        let t: Node | null = null;
        while ((n = tw.nextNode())) if (n.textContent?.trim() && !(n.parentElement?.closest("[data-testid='session-remote-running']"))) { t = n; break; }
        const rg = document.createRange();
        if (t) rg.selectNodeContents(t);
        return { icon: icon ? icon.getBoundingClientRect().top - top : null, text: t ? rg.getBoundingClientRect().top - top : null, h: btn.getBoundingClientRect().height };
      });
      const measure = async (n: number) => {
        seedRemote(n);
        await page.goto("/s/bantou");
        if (n) await expect(page.getByTestId("session-remote-open").first()).toHaveAttribute("data-running", String(n), { timeout: 15000 });
        await openPhoneActions(page);
        await page.waitForTimeout(300);
        return offs("session-remote-open");
      };
      const idle = await measure(0);
      const running = await measure(1);
      console.log(`REMOTE ${w}`, JSON.stringify({ idle, running }));
      expect(idle.icon).not.toBeNull();
      expect(idle.text).not.toBeNull();
      expect(Math.abs(running.icon! - idle.icon!), "icon moved by the running count").toBeLessThanOrEqual(1);
      expect(Math.abs(running.text! - idle.text!), "label moved by the running count").toBeLessThanOrEqual(1);
      expect(Math.abs(running.h - idle.h)).toBeLessThanOrEqual(1);
    });
  });
}
