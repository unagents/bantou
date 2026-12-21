import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// The center answers, but could not read some of its session records (GraphQL `sessions`: `reason`, with `reachable` true when only the
// records of the agents other than Claude are unreadable). The screen says so, throws nothing away, and is as before once it is repaired.
const RAW = (file: string) => `session の記録を読めていない（直して center を起動し直す）: 状態ファイルを読めない: /Users/x/.bantou/center/${file} JSON として不正`;
const CL = { name: "cl", state: "connected", agent: "claude" };
const CO = { name: "co", state: "connected", agent: "codex", agentId: "codex", agentName: "codex" };
const list = async (stack: Stack, rows: Record<string, unknown>[], o: { partial?: string; all?: string } = {}) => {
  stack.center.tools.set("session_list", rows);
  for (const [k, v] of [["sessions_reason", o.partial], ["sessions_unreachable", o.all]] as const) {
    if (v) stack.center.tools.set(k, v as never);
    else stack.center.tools.delete(k);
  }
  await stack.pushSessionsEvent("changed", "cl");
};
const composer = (page: Page) => page.getByTestId("composer-input");

export function recordsUnreadableTests(sizes: readonly (readonly [string, { width: number; height: number }])[]) {
  test.afterEach(({ stack }) => void stack.center.tools.delete("session_list"));
  for (const [label, size] of sizes) {
    const phone = size.width < 1024;
    test(`${label}: the other agents' records are unreadable: told with what to do, the open session and its draft stay, gone once repaired`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      await list(stack, [CL, CO]);
      await page.goto("/");
      await page.locator(phone ? '[data-testid="side-row"][data-name="co"] [data-testid="side-link"]' : '[data-testid="side-row"][data-name="co"]').click();
      await composer(page).fill("書きかけの文");
      stack.mutations.length = 0;

      await list(stack, [CL], { partial: RAW("agent-sessions.json") });
      const notice = page.getByTestId("session-list-notice");
      await expect(notice).toContainText("Claude 以外のセッションの記録を読めません");
      await expect(notice).toContainText("center を起動し直してください");
      // the file is told when asked for
      await expect(notice.getByTestId("session-list-notice-detail")).toBeHidden();
      await notice.getByTestId("session-list-notice-more").click();
      await expect(notice.getByTestId("session-list-notice-detail")).toContainText("agent-sessions.json");
      // not "gone", and no other session is opened (and woken) in its place
      // (web: the URL asks for the session; desktop: it is only selected)
      const hidden = page.locator('[data-testid="session-missing"], [data-testid="session-hidden"]');
      await expect(hidden).toContainText("「co」は今、一覧に出ていません");
      await expect(page.getByText("その session は無い")).toHaveCount(0);
      expect(stack.mutations.map((m) => m.name)).not.toContain("wakeSession");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      await list(stack, [CL, CO]);
      await expect(notice).toHaveCount(0);
      await expect(hidden).toHaveCount(0);
      await expect(composer(page)).toHaveValue("書きかけの文");
    });

    test(`${label}: Claude's records are unreadable: the last list stays, not called a lost connection`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      await list(stack, [CL, CO]);
      await page.goto("/");
      const rows = page.getByTestId("side-row");
      await expect(rows).toHaveCount(2);
      await list(stack, [CO], { all: RAW("sessions.json") });
      await expect(page.getByTestId("session-list-notice")).toContainText("セッションの記録を読めないので、一覧が欠けているかもしれません");
      await expect(rows).toHaveCount(2);
      await expect(page.getByText("つながらない")).toHaveCount(0);
      // in an opened session too: the mark in the header alone does not say what to do (a phone has no hover for its reason)
      await page.locator(phone ? '[data-testid="side-row"][data-name="cl"] [data-testid="side-link"]' : '[data-testid="side-row"][data-name="cl"]').click();
      await expect(page.getByTestId("session-unreachable")).toHaveText("記録を読めない");
      await expect(page.getByTestId("session-list-notice")).toContainText("center を起動し直してください");
      await expect(composer(page)).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await list(stack, [CL, CO]);
      await expect(page.getByTestId("session-list-notice")).toHaveCount(0);
    });

    test(`${label}: a list with a reason and no rows does not say there is no session`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      await list(stack, [], { partial: RAW("agent-sessions.json") });
      await page.goto("/");
      await expect(page.getByTestId("session-list-notice")).toBeVisible();
      await expect(page.getByTestId("no-sessions")).toHaveCount(0);
      await expect(page.getByText("center にセッションが無い")).toHaveCount(0);
    });
  }
}
