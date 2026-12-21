// H9: iPad landscape (width >= 1024px, pointer: coarse): session names in the side list stay readable (>= 80px, as wide as a PC's 87px),
// and the conversation column is not squeezed (>= 420px). A mouse PC keeps the old side width (240px).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const LONG = "agent-message-long-name";
const list = (stack: import("./stack").Stack) =>
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation", activity: "working", background: { subagents: 2, tasks: 1 } },
    { name: LONG, state: "connected", activity: "needs-input" },
    { name: "idle-one", state: "connected", activity: "idle" },
    { name: "sleepy-session", state: "stopped", sleeping: true },
    { name: "working-two", state: "connected", activity: "working", background: { subagents: 1, tasks: 0 } },
    { name: "alpha", state: "connected" },
  ]);
async function widths(page: Page) {
  return page.evaluate(() => {
    const names = [...document.querySelectorAll<HTMLElement>('[data-testid="side-row"]')].map((r) => { const e = r.querySelector<HTMLElement>("span.truncate")!; const w = e.getBoundingClientRect().width; /* scrollWidth is rounded to an integer: a fully shown short name (35.97px wide, scrollWidth 36) is not cut, so allow 1px */ return e.scrollWidth - w > 1 ? w : 999; });
    const nav = document.querySelector<HTMLElement>('nav[aria-label="セッション一覧"]')!.getBoundingClientRect().width;
    const conv = document.querySelector<HTMLElement>('[data-testid="conversation-session"]')!.getBoundingClientRect().width;
    return { names, nav, conv };
  });
}
for (const { w, h } of [{ w: 1180, h: 820 }, { w: 1024, h: 768 }])
  test.describe(`ipad side ${w}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    test("names >= 80px, conversation >= 420px", async ({ page, stack }) => {
      putConversationSession(stack);
      list(stack);
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("side-row").first()).toBeVisible();
      const r = await widths(page);
      console.log(`H9 ${w} ${JSON.stringify(r)}`);
      if (process.env.H9_SHOT) await page.screenshot({ path: `${process.env.H9_SHOT}/${w}-side.png` });
      expect(r.names.length).toBeGreaterThanOrEqual(6);
      for (const n of r.names) expect(n).toBeGreaterThanOrEqual(80);
      expect(r.conv).toBeGreaterThanOrEqual(420);
    });
  });
