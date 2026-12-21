import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; calls: { cmd: string; args?: Record<string, unknown> }[] };

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const calls = (page: Page, cmd: string) => withMock(page, (m, c) => m.calls.filter((x) => x.cmd === c).map((x) => x.args ?? {}), cmd);
/** The row's "スリープ / 止める" menu button (the sleep entry is inside it). */
const rowMenu = (page: Page, name: string) => page.locator(`[data-testid=session-row-menu][data-name=${name}]`);
const sleepItem = (page: Page) => page.getByRole("menuitem", { name: /スリープさせる/ });
const sleepClick = async (page: Page, name: string) => {
  await rowMenu(page, name).click();
  await sleepItem(page).click();
};
const expectSleep = async (page: Page, name: string, enabled: boolean) => {
  await rowMenu(page, name).click();
  await (enabled ? expect(sleepItem(page)).toBeEnabled() : expect(sleepItem(page)).toBeDisabled());
  await page.keyboard.press("Escape");
};
/** Any click in the window re-reads the center first. */
const act = (page: Page) => page.locator("header h1").click();

test.describe("session sleep", () => {
  test.use({ seed: boardSeed });

  test("the sleep button sends session_sleep and the row shows スリープ; the button is disabled while asleep", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toHaveCount(0);
    await sleepClick(page, "agent-messenger");
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toHaveText("スリープ");
    expect(await calls(page, "session_sleep")).toEqual([{ name: "agent-messenger" }]);
    expect(await withMock(page, (m) => m.centerSessions.find((s) => s.name === "agent-messenger")?.state)).toBe("stopped");
    await expectSleep(page, "agent-messenger", false);
    // the other rows are untouched
    await expect(sideRow(page, "stroke-board").getByTestId("side-sleeping")).toHaveCount(0);
  });

  test("a sleeping row shows スリープ where the context usage is (not both); an awake row shows the context usage", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await withMock(page, (m) => {
      for (const s of m.centerSessions) {
        if (s.name === "agent-messenger" || s.name === "stroke-board")
          s.contextUsage = { usedTokens: 84_000, windowTokens: 200_000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" };
      }
    });
    await act(page);
    const usage = (name: string) => sideRow(page, name).getByTestId("context-usage");
    await expect(usage("agent-messenger")).toHaveText("42%");
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toHaveCount(0);
    await sleepClick(page, "agent-messenger");
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toHaveText("スリープ");
    await expect(usage("agent-messenger")).toHaveCount(0);
    // the awake row is unchanged
    await expect(usage("stroke-board")).toHaveText("42%");
    await expect(sideRow(page, "stroke-board").getByTestId("side-sleeping")).toHaveCount(0);
  });

  test("the sleep button is disabled while work is going on (same conditions the center refuses), and enabled again when idle", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    const patch = (p: Record<string, unknown>) =>
      withMock(page, (m, a) => void Object.assign(m.centerSessions.find((x) => x.name === "agent-messenger") ?? {}, a), p);
    await patch({ state: "connected", activity: "working" });
    await act(page);
    await expectSleep(page, "agent-messenger", false);
    await patch({ activity: "idle", background: { subagents: 1, tasks: 0 } });
    await act(page);
    await expectSleep(page, "agent-messenger", false);
    await patch({ activity: "needs-input", background: { subagents: 0, tasks: 0 } });
    await act(page);
    await expectSleep(page, "agent-messenger", false);
    await patch({ activity: "idle" });
    await act(page);
    await expectSleep(page, "agent-messenger", true);
    expect(await calls(page, "session_sleep")).toEqual([]);
  });

  test("the sleep button is pressable while the number of background runs is unknown: it asks first, and sleeps only when the user continues", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    const patch = (p: Record<string, unknown>) =>
      withMock(page, (m, a) => void Object.assign(m.centerSessions.find((x) => x.name === "agent-messenger") ?? {}, a), p);
    await patch({ state: "connected", activity: "idle", background: { subagents: 0, tasks: 0 }, backgroundKnown: false });
    await act(page);
    await expectSleep(page, "agent-messenger", true);
    // cancel: nothing is sent
    await sleepClick(page, "agent-messenger");
    await expect(page.getByText("裏の作業が在るか分からない。眠らせると、動いている物は止まる")).toBeVisible();
    await page.getByTestId("sleep-confirm-cancel").click();
    expect(await calls(page, "session_sleep")).toEqual([]);
    // continue: the sleep goes with the acknowledgement
    await sleepClick(page, "agent-messenger");
    await page.getByTestId("sleep-confirm-continue").click();
    await expect.poll(async () => (await calls(page, "session_sleep")).length).toBe(1);
    expect(JSON.stringify(await calls(page, "session_sleep"))).toContain("acknowledgeUnknownBackground");
  });

  test("opening a sleeping session wakes it (session_wake); a session that is awake is not woken", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await withMock(page, (m) => {
      const s = m.centerSessions.find((x) => x.name === "agent-messenger");
      if (s) Object.assign(s, { sleeping: true, state: "stopped" });
    });
    await act(page);
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toBeVisible();
    expect(await calls(page, "session_wake")).toEqual([]);
    await pickSession(page, "agent-messenger");
    await expect(sideRow(page, "agent-messenger").getByTestId("side-sleeping")).toHaveCount(0);
    expect(await calls(page, "session_wake")).toEqual([{ name: "agent-messenger" }]);
    // opening an awake session does not call session_wake again
    await pickSession(page, "stroke-board");
    await pickSession(page, "agent-messenger");
    expect(await calls(page, "session_wake")).toEqual([{ name: "agent-messenger" }]);
  });

  test("putting the open session to sleep does not wake it again", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "stroke-board");
    await sleepClick(page, "stroke-board");
    await expect(sideRow(page, "stroke-board").getByTestId("side-sleeping")).toBeVisible();
    await act(page);
    await expect(sideRow(page, "stroke-board").getByTestId("side-sleeping")).toBeVisible();
    expect(await calls(page, "session_wake")).toEqual([]);
    // clicking the row again opens it: it wakes
    await sideRow(page, "stroke-board").click();
    await expect(sideRow(page, "stroke-board").getByTestId("side-sleeping")).toHaveCount(0);
    expect(await calls(page, "session_wake")).toEqual([{ name: "stroke-board" }]);
  });
  test("a project from the center config has no sleep button (it cannot be put to sleep); the others do", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      const s = (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerSessions.find((x) => x.name === "careery");
      if (s) s.source = "config";
    });
    await act(page);
    await expect(sideRow(page, "careery")).toBeVisible();
    await expect(rowMenu(page, "careery")).toHaveCount(0);
    await expectSleep(page, "stroke-board", true);
  });
});
