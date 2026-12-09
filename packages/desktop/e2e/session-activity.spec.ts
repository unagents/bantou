import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; centerSessionsChanged: (reason: string, name: string) => void };

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)(
        (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__,
        a,
      ),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const setActivity = (page: Page, name: string, activity: string | null, state = "connected") =>
  withMock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === a.name);
      if (s) {
        s.activity = a.activity;
        s.activityAt = a.activity ? "2026-11-09T10:00:00.000Z" : null;
        s.state = a.state;
      }
    },
    { name, activity, state },
  );
const setRemote = (page: Page, name: string, remote: { running: number; waitingReply: number } | null) =>
  withMock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === a.name);
      if (s) s.remote = a.remote;
    },
    { name, remote },
  );
/** Any click in the window re-reads the center first. */
const act = (page: Page) => page.locator("header h1").click();
const mark = (page: Page, name: string) => sideRow(page, name).getByTestId("session-activity");
const progressMark = (page: Page, name: string) => sideRow(page, name).getByTestId("session-progress");
const count = (page: Page, key: string) => page.getByTestId(`session-activity-summary-${key}`);

test.describe("session activity", () => {
  // The seed has one waiting thread, on a task of "careery".
  test.use({ seed: boardSeed });

  test("three states are marked on the rows and counted in the summary; unknown shows nothing", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await setActivity(page, "stroke-board", "working");
    await setActivity(page, "agent-messenger", "idle");
    await setActivity(page, "careery", "unknown");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "working");
    await expect(progressMark(page, "stroke-board")).toHaveCount(1);
    await expect(mark(page, "stroke-board")).toHaveText("");
    await expect(mark(page, "stroke-board")).toHaveAttribute("title", /^cap 処理中: /);
    await expect(mark(page, "stroke-board")).toHaveAttribute("aria-label", /^cap 処理中: /);
    await expect(mark(page, "agent-messenger")).toHaveAttribute("data-activity", "idle");
    await expect(mark(page, "agent-messenger")).toHaveText("");
    await expect(mark(page, "agent-messenger")).toHaveAttribute("title", /^待機: /);
    await expect(mark(page, "agent-messenger")).toHaveAttribute("aria-label", /^待機: /);
    // careery: center says unknown, but its task has a waiting thread → needs-input
    await expect(mark(page, "careery")).toHaveAttribute("data-activity", "needs-input");
    await expect(mark(page, "careery")).toHaveText("");
    await expect(mark(page, "careery")).toHaveAttribute("title", /^返答待ち: /);
    await expect(mark(page, "careery")).toHaveAttribute("aria-label", /^返答待ち: /);
    await expect(page.getByTestId("session-activity-summary")).toBeVisible();
    // chips: icon + count only; the label is in title / aria-label
    await expect(count(page, "progress")).toHaveText("1");
    await expect(count(page, "progress")).toHaveAttribute("data-count", "1");
    await expect(count(page, "progress")).toHaveAttribute("title", "作業進行中");
    await expect(count(page, "progress")).toHaveAttribute("aria-label", "作業進行中 1");
    await expect(count(page, "needs-input")).toHaveText("1");
    await expect(count(page, "needs-input")).toHaveAttribute("data-count", "1");
    await expect(count(page, "needs-input")).toHaveAttribute("title", "返答待ち");
    await expect(count(page, "needs-input")).toHaveClass(/text-warning/);
    await expect(count(page, "idle")).toHaveText("1");
    await expect(count(page, "idle")).toHaveAttribute("data-count", "1");
    await expect(count(page, "idle")).toHaveAttribute("title", "待機");
    // no label text anywhere in the summary or on the rows' marks
    await expect(page.getByTestId("session-activity-summary")).not.toContainText(/作業進行中|返答待ち|待機/);
    // header counts threads, not sessions
    await expect(page.locator('header[data-tauri-drag-region="deep"]')).toContainText("返答待ち 1");
  });

  test("the center's needs-input shows without a thread; unknown / stopped show no mark", async ({ page }) => {
    // fixed clock: 状態不明 shows only 5 s after connecting
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
    await page.goto("/");
    await pickSession(page, "careery");
    await setActivity(page, "stroke-board", "needs-input");
    await setActivity(page, "agent-messenger", "working", "stopped");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "needs-input");
    await expect(mark(page, "agent-messenger")).toHaveCount(0);
    await expect(count(page, "needs-input")).toHaveAttribute("data-count", "2");
    await expect(count(page, "progress")).toHaveAttribute("data-count", "0");
    await setActivity(page, "stroke-board", "unknown");
    await act(page);
    // before 5 s since connecting: no mark
    await page.clock.fastForward(3000);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    // after 5 s: 状態不明
    await page.clock.fastForward(3000);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "unknown");
  });

  test("an activity SSE event re-reads the list", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await setActivity(page, "stroke-board", "working");
    await withMock(page, (m) => m.centerSessionsChanged("activity", "stroke-board"));
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "working");
  });

  test("clicking a count narrows the rows to that state, again releases it", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await setActivity(page, "stroke-board", "working");
    await setActivity(page, "agent-messenger", "idle");
    await act(page);
    await expect(sideRow(page, "careery")).toBeVisible();
    await count(page, "idle").click();
    await expect(sideRow(page, "agent-messenger")).toBeVisible();
    await expect(sideRow(page, "stroke-board")).toHaveCount(0);
    await expect(sideRow(page, "careery")).toHaveCount(0);
    await count(page, "idle").click();
    await expect(sideRow(page, "stroke-board")).toBeVisible();
    await expect(sideRow(page, "careery")).toBeVisible();
    // the filter releases itself when its state disappears
    await count(page, "progress").click();
    await expect(sideRow(page, "careery")).toHaveCount(0);
    await setActivity(page, "stroke-board", "idle");
    await act(page);
    await expect(sideRow(page, "careery")).toBeVisible();
  });

  test("remote running shows the progress mark while the cap stays idle; it counts as 作業進行中 and is kept by its filter", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await setActivity(page, "stroke-board", "idle");
    await setRemote(page, "stroke-board", { running: 2, waitingReply: 0 });
    await setActivity(page, "agent-messenger", "idle");
    await act(page);
    // the cap itself is just waiting (待機) while remote work is in progress: two separate axes
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "idle");
    await expect(progressMark(page, "stroke-board")).toHaveAttribute("title", /^作業進行中: .*remote の作業 2 件/);
    await expect(progressMark(page, "stroke-board")).toHaveAttribute("aria-label", /^作業進行中: /);
    await expect(mark(page, "agent-messenger")).toHaveAttribute("data-activity", "idle");
    await expect(progressMark(page, "agent-messenger")).toHaveCount(0);
    await expect(count(page, "progress")).toHaveAttribute("data-count", "1");
    await expect(count(page, "idle")).toHaveAttribute("data-count", "2");
    await expect(page.getByTestId("session-activity-summary").locator("button")).toHaveCount(3);
    await count(page, "progress").click();
    await expect(sideRow(page, "stroke-board")).toBeVisible();
    await expect(sideRow(page, "agent-messenger")).toHaveCount(0);
  });

  test("a subagent / background run keeps 作業進行中 while the cap is idle, and it goes out when they end", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setActivity(page, "stroke-board", "idle");
    await withMock(page, (m) => {
      const s = m.centerSessions.find((x) => x.name === "stroke-board");
      if (s) s.background = { subagents: 1, tasks: 2 };
    });
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "idle");
    await expect(progressMark(page, "stroke-board")).toHaveAttribute("title", /subagent 1 件、background の実行 2 件/);
    await withMock(page, (m) => {
      const s = m.centerSessions.find((x) => x.name === "stroke-board");
      if (s) s.background = { subagents: 0, tasks: 0 };
    });
    await act(page);
    await expect(progressMark(page, "stroke-board")).toHaveCount(0);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "idle");
  });

  test("remote waitingReply shows 返答待ち with the unanswered count in the tooltip", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setActivity(page, "stroke-board", "idle");
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 3 });
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "needs-input");
    await expect(mark(page, "stroke-board")).toHaveAttribute("title", /worker の質問に未返答 3 件/);
    // careery (thread waiting) + stroke-board (remote ask) = 2 sessions
    await expect(count(page, "needs-input")).toHaveAttribute("data-count", "2");
    // work in progress is a separate axis (`sessionProgress`): the remote task that still runs is counted there as well
    await expect(progressMark(page, "stroke-board")).toHaveAttribute("title", /^作業進行中: .*remote の作業 1 件/);
    await expect(count(page, "progress")).toHaveAttribute("data-count", "1");
  });

  test("priority of the cap's state: claude needs-input > remote waitingReply > remote trouble > claude working / idle (work in progress is a separate mark); stopped keeps its own display", async ({ page }) => {
    // fixed clock: 状態不明 shows only 5 s after connecting
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
    await page.goto("/");
    await pickSession(page, "careery");
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 0 });
    await setActivity(page, "stroke-board", "working");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "working");
    await setActivity(page, "stroke-board", "needs-input");
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 2 });
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "needs-input");
    await expect(mark(page, "stroke-board")).toHaveAttribute("title", /未返答 2 件/);
    await setActivity(page, "stroke-board", "working");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "needs-input");
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 0 });
    await setActivity(page, "stroke-board", "unknown");
    await act(page);
    // before 5 s since connecting: no mark
    await page.clock.fastForward(3000);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    await expect(progressMark(page, "stroke-board")).toHaveCount(1);
    // after 5 s: 状態不明
    await page.clock.fastForward(3000);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "unknown");
    await expect(progressMark(page, "stroke-board")).toHaveCount(1);
    // not connected: remote running is not shown, an unanswered ask still is
    await setActivity(page, "stroke-board", "idle", "stopped");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 1 });
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "needs-input");
    // an older center sends no remote
    await setRemote(page, "stroke-board", null);
    await setActivity(page, "stroke-board", "idle");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "idle");
  });

  test("a remote SSE event re-reads the list (no polling)", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setActivity(page, "stroke-board", "idle");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "idle");
    await setRemote(page, "stroke-board", { running: 1, waitingReply: 0 });
    // no click: only the event
    await withMock(page, (m) => m.centerSessionsChanged("remote", "stroke-board"));
    await expect(progressMark(page, "stroke-board")).toHaveCount(1);
  });

  test("screenshot", async ({ page }, testInfo) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await setActivity(page, "stroke-board", "working");
    await setActivity(page, "agent-messenger", "idle");
    await setRemote(page, "agent-messenger", { running: 1, waitingReply: 0 });
    await act(page);
    await expect(mark(page, "careery")).toBeVisible();
    // Only for the picture: a wider menu so the names are not cut, and wait until every icon's mask is loaded
    // (icons are fetched lazily; without the wait the picture shows blanks).
    await page.locator("nav[aria-label=セッション一覧]").evaluate((n) => ((n as HTMLElement).style.width = "360px"));
    await page.waitForFunction(() => {
      const icons = [...document.querySelectorAll("nav[aria-label=セッション一覧] [class*='i-lucide']")];
      return (
        icons.length >= 6 &&
        icons.every((e) => {
          const s = getComputedStyle(e);
          return (s.maskImage || s.webkitMaskImage || "none") !== "none";
        })
      );
    });
    await page.locator("nav[aria-label=セッション一覧]").screenshot({ path: process.env.SHOT ?? testInfo.outputPath("activity-side.png") });
  });
});

test.describe("session activity: the state cannot be read", () => {
  test.use({ seed: boardSeed });

  test("a connected session whose activity is unknown shows 状態不明 after 5 s, counted nowhere", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await pickSession(page, "careery");
    await setActivity(page, "stroke-board", "unknown");
    await setActivity(page, "agent-messenger", "idle");
    await act(page);
    // right after connecting: nothing yet (no flicker before the first state)
    await expect(mark(page, "agent-messenger")).toHaveAttribute("data-activity", "idle");
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    await page.clock.fastForward(6000);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveAttribute("data-activity", "unknown");
    await expect(mark(page, "stroke-board")).toHaveAttribute("title", "状態不明: 作業状態を読み取れない");
    await expect(mark(page, "stroke-board")).toHaveAttribute("aria-label", "状態不明: 作業状態を読み取れない");
    await expect(mark(page, "stroke-board").locator("[aria-hidden]")).not.toHaveClass(/text-(error|warning)/);
    await expect(count(page, "idle")).toHaveAttribute("data-count", "1");
    await expect(count(page, "progress")).toHaveAttribute("data-count", "0");
    await expect(count(page, "needs-input")).toHaveAttribute("data-count", "1");
    // an older center without the field, a stopped / sleeping session: nothing
    await setActivity(page, "stroke-board", null);
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    await setActivity(page, "stroke-board", "unknown", "stopped");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
    await setActivity(page, "stroke-board", "unknown", "starting");
    await act(page);
    await expect(mark(page, "stroke-board")).toHaveCount(0);
  });
});
