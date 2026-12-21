// The center could not read the records of the sessions of the agents other than Claude (`sessions`: `reachable` true with a `reason`).
// On the desktop the open session is only selected (no URL): it stays selected while it is missing from the list, and its draft stays.
import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; sessionsReason: string | null; centerSessionsChanged: (r?: string | null, n?: string | null) => void };
const list = (page: Page, names: string[], reason: string | null) =>
  page.evaluate(
    ([n, r]) => {
      const m = (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__;
      m.centerSessions = (n as string[]).map((name) => ({ name, path: `/x/${name}`, state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", view: "conversation" }));
      m.sessionsReason = r as string | null;
      m.centerSessionsChanged("changed", "cl");
    },
    [names, reason] as const,
  );

test.describe("the other agents' session records are unreadable", () => {
  test.use({ seed: boardSeed });
  test("told with what to do; the open session stays selected and its draft stays; gone once repaired", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("side-row").first()).toBeVisible();
    await list(page, ["cl", "co"], null);
    await pickSession(page, "co");
    await page.getByTestId("composer-input").fill("書きかけの文");
    await list(page, ["cl"], "session の記録を読めていない（直して center を起動し直す）: 状態ファイルを読めない: /x/agent-sessions.json JSON として不正");
    const notice = page.getByTestId("session-list-notice");
    await expect(notice).toContainText("Claude 以外のセッションの記録を読めません");
    await expect(page.getByTestId("session-hidden")).toContainText("「co」は今、一覧に出ていません");
    await expect(sideRow(page, "cl")).toBeVisible();
    await expect(page.locator("[data-testid=session-main]")).toHaveCount(0);
    await list(page, ["cl", "co"], null);
    await expect(notice).toHaveCount(0);
    await expect(page.locator('[data-testid=session-main][data-session="co"]')).toBeVisible();
    await expect(page.getByTestId("composer-input")).toHaveValue("書きかけの文");
  });
});
