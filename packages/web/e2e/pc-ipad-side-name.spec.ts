// H9: a mouse PC keeps the side width (240px).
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
    const names = [...document.querySelectorAll<HTMLElement>('[data-testid="side-row"]')].map((r) => { const e = r.querySelector<HTMLElement>("span.truncate")!; return Math.min(e.getBoundingClientRect().width, 80) < Math.min(e.scrollWidth, 80) ? e.getBoundingClientRect().width : 999; });
    const nav = document.querySelector<HTMLElement>('nav[aria-label="セッション一覧"]')!.getBoundingClientRect().width;
    const conv = document.querySelector<HTMLElement>('[data-testid="conversation-session"]')!.getBoundingClientRect().width;
    return { names, nav, conv };
  });
}
test.describe("mouse side", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  test("side stays 240px", async ({ page, stack }) => {
    putConversationSession(stack);
    list(stack);
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("side-row").first()).toBeVisible();
    expect(Math.round((await widths(page)).nav)).toBe(240);
  });
});
