import type { Page } from "@playwright/test";

import { expect, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason: string, name: string) => void;
};
const mock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const SESSION = "agent-messenger";
const mark = (page: Page) => sideRow(page, SESSION).getByTestId("session-activity");
/** center の一覧の値だけを変える（知らせは出さない）。 */
const setQuiet = (page: Page, state: string, activity: string | null) =>
  mock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === "agent-messenger");
      if (s) Object.assign(s, { state: a.state, activity: a.activity, activityAt: a.activity ? "2026-12-08T10:00:00.000Z" : null });
    },
    { state, activity },
  );

test("starting → connected: the center's changed notice makes the list refetch, so the row gets its mark and the summary counts it", async ({ page }) => {
  await page.goto("/");
  await setQuiet(page, "starting", null);
  await mock(page, (m) => m.centerSessionsChanged("created", "agent-messenger"));
  await expect(mark(page)).toHaveCount(0);
  // the center goes connected / idle; until it says so the screen keeps the starting list
  await setQuiet(page, "connected", "idle");
  await expect(mark(page)).toHaveCount(0);
  // the one notice the center sends on connected
  await mock(page, (m) => m.centerSessionsChanged("changed", "agent-messenger"));
  await expect(mark(page)).toHaveAttribute("data-activity", "idle");
  await expect(page.getByTestId("session-activity-summary-idle")).not.toHaveAttribute("data-count", "0");
});
